/** One-time import of a filtered, user-authorized visible DOM capture. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {receivePortfolio} from './mobile-host.mjs';

const [file,nativeRoot]=process.argv.slice(2);
try {
  if(!file || !nativeRoot)throw Error('Uso: node capture-import.mjs <cattura-privata.json> <directory-native>');
  const stat=await fs.stat(file);
  if(stat.size>200000)throw Error('Cattura oltre limite');
  const raw=JSON.parse(await fs.readFile(file,'utf8'));
  console.log(JSON.stringify(await receivePortfolio(raw,path.resolve(nativeRoot))));
} catch(e) {console.error(String(e.message));process.exitCode=1;}
