import { app } from 'electron';
import { enableCompileCache } from 'node:module';
import path from 'node:path';

/**
 * The first file that runs. It keeps the compiled form of the program in the data folder,
 * so later starts do not compile it again, and then loads the program itself.
 */
// Tests use their own folders, so they can never touch real books.
if (process.env.SPS_DATA_DIR) app.setPath('userData', path.resolve(process.env.SPS_DATA_DIR));
try {
  enableCompileCache(path.join(app.getPath('userData'), 'Program Cache'));
} catch { /* only slower */ }
require('./app.cjs');
