import fs from 'node:fs';

// 通道随签名安装包分发，正式版和源码工作区默认使用正式通道。
const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const managerWorkTest = manifest.clawchatChannel === 'manager-work-test';
export const agentLab = manifest.clawchatChannel === 'agent-lab';
export const workbenchTest = agentLab || managerWorkTest || manifest.clawchatChannel === 'workbench-test';
export const testBuild = workbenchTest ? manifest.clawchatTestBuild || 1 : null;
