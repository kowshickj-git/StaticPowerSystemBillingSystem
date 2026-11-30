import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { damagedFiles, freeSpace, installLocal, isOpen, missingFiles, readManifest, readReceipt, removalScript, RUNTIME, samePath, SetupError } from './files';
import { APP_ID, APP_NAME, compareVersions, type Installed, type Kind, type Manifest, type Page, type Progress } from './types';
import { CMD, findMsi, installMsi, msiProblem, register, removeMsi, run, smartAppControl, unregister } from './windows';

/** Where things go. Tests use their own folders and registry key. */
export interface Places {
  desktop: string;
  startMenu: string;
  /** The local version's folder. */
  local: string;
  /** The normal version's program. */
  program: string;
  /** The books. Setup never changes anything there. */
  books: string;
  temp: string;
  registry: string;
}

interface Link { target: string; args?: string; cwd?: string; description?: string; icon?: string; iconIndex?: number; appUserModelId?: string }
export interface Shell {
  writeShortcutLink: (file: string, operation: 'create' | 'update' | 'replace', options: Link) => boolean;
  readShortcutLink: (file: string) => Link;
}

const LABEL = { check: 'Checking the files', copy: 'Setting up', desktop: 'Putting the icon on the desktop', earlier: 'Removing the earlier version', test: 'Making sure that it opens' };
const PUBLISHER = 'Static Power Systems';

export class Setup {
  readonly logFile: string;
  private progress: (p: Progress) => void = () => undefined;

  constructor(readonly base: string, readonly places: Places, private readonly shell: Shell) {
    this.logFile = path.join(places.temp, 'setup.log');
    fs.mkdirSync(places.temp, { recursive: true });
  }

  log(text: string): void {
    try {
      fs.appendFileSync(this.logFile, `${new Date().toISOString()} ${text}\n`);
    } catch { /* never a reason to stop */ }
  }

  onProgress(listener: (p: Progress) => void): void {
    this.progress = listener;
  }

  private step(label: string): void {
    this.progress({ label, done: 0, total: 0 });
  }

  private get links(): string[] {
    return [this.places.desktop, this.places.startMenu].map((d) => path.join(d, `${APP_NAME}.lnk`));
  }
  private get key(): string {
    return `${this.places.registry}\\${APP_ID}.local`;
  }
  private runtime(dir = this.places.local): string {
    return path.join(dir, ...RUNTIME.split('/'));
  }

  /** What is on this computer now. */
  async installed(): Promise<Installed | null> {
    const receipt = readReceipt(this.places.local);
    if (receipt) return { kind: 'local', version: receipt.version };
    const msi = await findMsi();
    return msi ? { kind: 'normal', version: msi.version } : null;
  }

  private damaged(files: string[]): Page {
    this.log(`missing or damaged: ${files.join(', ')}`);
    return { name: 'damaged', files: files.slice(0, 4) };
  }

  /** The first page. */
  async page(): Promise<Page> {
    let manifest: Manifest;
    try {
      manifest = readManifest(this.base);
    } catch (e) {
      this.log(`files.json: ${(e as Error).message}`);
      return this.damaged(['setup/files.json']);
    }
    const missing = missingFiles(this.base, manifest.files);
    if (missing.length) return this.damaged(missing);
    const installed = await this.installed();
    if (installed && compareVersions(installed.version, manifest.version) > 0) return { name: 'newer', installed };
    // A computer keeps the kind it has. A new one gets the normal version, if Windows allows that.
    if (installed?.kind === 'local') return { name: 'ready', kind: 'local', installed };
    const sac = await smartAppControl();
    this.log(`version ${manifest.version}, installed: ${installed ? `${installed.kind} ${installed.version}` : 'no'}, Smart App Control: ${sac}`);
    return sac === 1 ? { name: 'blocked', why: 'smart-app-control' } : { name: 'ready', kind: 'normal', installed };
  }

  /** Sets up this kind. Whatever goes wrong, the earlier version and the books stay as they are. */
  async install(kind: Kind): Promise<Page> {
    try {
      const manifest = readManifest(this.base);
      const was = await this.installed();
      if (was && compareVersions(was.version, manifest.version) > 0) return { name: 'newer', installed: was };
      if (isOpen(this.places.books)) return { name: 'open' };
      const files = manifest.files.filter((f) => (kind === 'local' ? f.to : f.path === manifest.msi));
      const needed = files.reduce((n, f) => n + f.size, 0) * (kind === 'local' ? 1 : 4) + 100_000_000;
      if (freeSpace(this.places.local) < needed) return { name: 'space', needed: Math.ceil(needed / 1e6), drive: path.parse(this.places.local).root };
      const bad = await damagedFiles(this.base, files, LABEL.check, this.progress);
      if (bad.length) return this.damaged(bad);
      this.log(`setting up ${kind} ${manifest.version}`);
      return kind === 'local' ? await this.installLocal(manifest, was) : await this.installNormal(manifest, was);
    } catch (e) {
      return this.failed(e);
    }
  }

  private failed(e: unknown): Page {
    this.log(e instanceof Error ? e.stack ?? e.message : String(e));
    return { name: 'failed', message: e instanceof SetupError ? e.message : `Details: ${e instanceof Error ? e.message : String(e)}`, log: this.logFile };
  }

  private async installNormal(manifest: Manifest, was: Installed | null): Promise<Page> {
    this.step(LABEL.copy);
    const result = await installMsi(path.join(this.base, manifest.msi), path.join(this.places.temp, 'installer.log'));
    const problem = msiProblem(result);
    this.log(`installer: code ${result.code} ${result.problem}`);
    if (problem) return problem.blocked ? { name: 'blocked', why: 'windows' } : { name: 'failed', message: problem.text, log: this.logFile };
    this.step(LABEL.test);
    const test = await run(this.places.program, ['--setup-check'], 120_000, this.env());
    this.log(`program check: code ${test.code} ${test.problem}`);
    if (test.code !== 0) {
      // Windows let it in but does not let it run. It is of no use here, so it is taken out again.
      const msi = await findMsi();
      if (msi) await removeMsi(msi.code, path.join(this.places.temp, 'installer.log'));
      return { name: 'blocked', why: 'windows' };
    }
    // The two kinds would otherwise share one icon.
    if (readReceipt(this.places.local)) {
      this.step(LABEL.earlier);
      await this.takeOut();
    }
    return { name: 'done', kind: 'normal', was, noDesktop: !fs.existsSync(this.links[0]) };
  }

  private async installLocal(manifest: Manifest, was: Installed | null): Promise<Page> {
    const { local } = this.places;
    await installLocal(this.base, manifest, local, LABEL.copy, this.progress);
    this.step(LABEL.test);
    const test = await run(this.runtime(), [local, '--setup-check'], 120_000, this.env());
    this.log(`program check: code ${test.code} ${test.problem}`);
    if (test.code !== 0) throw new SetupError('It was copied, but Windows does not let it start on this computer.');

    const msi = await findMsi();
    if (msi) {
      this.step(LABEL.earlier);
      this.log(`earlier version: code ${(await removeMsi(msi.code, path.join(this.places.temp, 'installer.log'))).code}`);
    }
    this.step(LABEL.desktop);
    const link: Link = {
      target: this.runtime(), args: `"${local}"`, cwd: local, description: 'GST billing and accounts', icon: path.join(local, 'icon.ico'), iconIndex: 0, appUserModelId: APP_ID,
    };
    const written = this.links.map((file) => {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        return this.shell.writeShortcutLink(file, 'create', link);
      } catch (e) {
        this.log(`shortcut ${file}: ${(e as Error).message}`);
        return false;
      }
    });
    const remover = `"${this.runtime()}" "${path.join(local, 'setup')}" --remove`;
    const listed = await register(this.key, {
      DisplayName: APP_NAME, DisplayVersion: manifest.version, Publisher: PUBLISHER, DisplayIcon: path.join(local, 'icon.ico'), InstallLocation: local,
      UninstallString: remover, QuietUninstallString: `${remover} --silent`, NoModify: 1, NoRepair: 1,
      EstimatedSize: Math.round(manifest.files.reduce((n, f) => n + (f.to ? f.size : 0), 0) / 1024),
    });
    this.log(`shortcuts: ${written.join(', ')}, listed in Settings: ${listed}`);
    return { name: 'done', kind: 'local', was, noDesktop: !written[0] };
  }

  /** The program is started as it is from the desktop, not as a part of this one. */
  private env(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    return env;
  }

  /** Removes the icons, the entry in Settings and the files of the local version. The books are somewhere else. */
  private async takeOut(): Promise<void> {
    const receipt = readReceipt(this.places.local);
    if (!receipt) throw new SetupError('It is not set up here, or its list of files is damaged.');
    for (const file of this.links) {
      try {
        if (fs.existsSync(file) && samePath(this.shell.readShortcutLink(file).target, this.runtime())) fs.rmSync(file);
      } catch (e) {
        this.log(`shortcut ${file}: ${(e as Error).message}`);
      }
    }
    await unregister(this.key);
    const script = path.join(this.places.temp, `remove-${Date.now()}.cmd`);
    fs.writeFileSync(script, removalScript(receipt.files));
    spawn(CMD(), ['/d', '/s', '/c', `""${script}""`], {
      detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, cwd: this.places.temp, env: { ...process.env, SPS_REMOVE: this.places.local },
    }).unref();
  }

  removePage(): Page {
    const receipt = readReceipt(this.places.local);
    return receipt ? { name: 'remove', version: receipt.version } : { name: 'failed', message: 'It is not set up here, or its list of files is damaged.', log: this.logFile };
  }

  async remove(): Promise<Page> {
    try {
      if (isOpen(this.places.books)) return { name: 'open' };
      await this.takeOut();
      return { name: 'removed', books: this.places.books };
    } catch (e) {
      return this.failed(e);
    }
  }

  /** The icon that opens the software. */
  opener(): string {
    return this.links.find((f) => fs.existsSync(f)) ?? '';
  }
}
