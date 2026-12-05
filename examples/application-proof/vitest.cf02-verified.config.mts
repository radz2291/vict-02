import config from './vitest.config.js';
import { fileURLToPath } from 'node:url';
const local = (path:string)=>fileURLToPath(new URL('../../packages/'+path,import.meta.url));
export default {...config,resolve:{...config.resolve,alias:[
  {find:'@victframework/application/renderer',replacement:local('application/dist/renderer.js')},
  {find:'@victframework/application/testing',replacement:local('application/dist/testing.js')},
  {find:'@victframework/application',replacement:local('application/dist/index.js')},
  {find:'@victframework/runtime',replacement:local('runtime/dist/index.js')},
  {find:'@victframework/sdk',replacement:local('sdk/dist/index.js')},
  {find:'$lib',replacement:fileURLToPath(new URL('./src/lib',import.meta.url))},
]}};
