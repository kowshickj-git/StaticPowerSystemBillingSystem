import { app } from 'electron';
import fs from 'node:fs';
import { enableCompileCache } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * The first file that runs. It keeps the compiled form of the program in the data folder,
 * so later starts do not compile it again, and then loads the program itself.
 */
// Tests use their own folders, so they can never touch real books.
if (process.env.SPS_DATA_DIR) app.setPath('userData', path.resolve(process.env.SPS_DATA_DIR));
if (process.argv.includes('--setup-check')) {
  // Setup starts it this way once, to see that Windows lets it run. No window and no books are opened.
  let works = false;
  try {
    new DatabaseSync(':memory:').close();
    works = fs.statSync(path.join(__dirname, 'app.cjs')).size > 0;
  } catch { /* it does not work */ }
  app.exit(works ? 0 : 1);
} else {
  try {
    enableCompileCache(path.join(app.getPath('userData'), 'Program Cache'));
  } catch { /* only slower */ }
  require('./app.cjs');
}
