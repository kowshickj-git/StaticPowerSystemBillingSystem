// Puts the sample books where the app test will find them: make-books <data folder> <documents folder>
import path from 'node:path';
import { sampleCompanies } from './sample';

const [data, docs] = process.argv.slice(2);
sampleCompanies(path.resolve(data), path.join(path.resolve(docs), 'Static Power System Billing Software')).close();
