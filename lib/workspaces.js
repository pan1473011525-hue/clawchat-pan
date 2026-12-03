import fs from 'node:fs';
import path from 'node:path';

export function workspaceRoots(room) {
  return [...new Set([room.cwd, ...(room.extraDirs || [])].filter(Boolean))];
}

export function agentWorkspace(room, agent) {
  const selected = room.agentWorkspaces?.[agent];
  return selected && workspaceRoots(room).includes(selected) ? selected : room.cwd;
}

export function roomForAgent(room, agent) {
  if (room.archivedJoint) return room;
  const cwd = agentWorkspace(room, agent);
  return { ...room, cwd, extraDirs: workspaceRoots(room).filter((dir) => dir !== cwd) };
}

function archiveDir(cwd) {
  let directory = fs.realpathSync(cwd);
  for (const name of ['.clawchat', 'chats']) {
    directory = path.join(directory, name);
    try { fs.mkdirSync(directory, { mode: 0o700 }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    if (!fs.lstatSync(directory).isDirectory()) throw new Error('聊天归档路径不是普通文件夹');
  }
  return directory;
}

// 公共消息由 ClawChat 落盘。共享同一个工作区的成员共用这份群记录。
export function archiveGroupMessage(room, message, names, sessions, recovered = false) {
  if (!room || room.archivedJoint || room.members.length < 2 || message.dm || message.pm || message.from === 'system') return [];
  if (!/^[a-z0-9_-]+$/i.test(room.id)) return [];
  const sender = message.taskStepId ? '任务步骤' : message.managerTaskId ? '总管 Bot（代老板派单）' : message.from === 'user' ? '用户' : names[message.from] || message.from;
  const time = new Date(message.ts).toISOString();
  const attachments = [...(message.images || []), ...(message.files || [])];
  const files = attachments.map((file) => `- ${file.name || file.id}`).join('\n');
  const session = message.managerResultId?.startsWith('step:') ? null : sessions[message.from];
  const entry = `\n## ${time} · ${sender}\n\n${message.text || ''}\n${files ? `\n${files}\n` : ''}${session ? `\n会话 ID：${session}\n` : ''}`;
  const receipt = message.deliveryId ? '\n<!-- ClawChat ' + message.deliveryId + ' -->\n' : '';
  const errors = [];
  const physicalRoots = new Set();
  for (const cwd of new Set(room.members.map((agent) => agentWorkspace(room, agent)))) {
    if (!cwd) continue;
    let fd;
    try {
      const root = fs.realpathSync(cwd);
      if (physicalRoots.has(root)) continue;
      physicalRoots.add(root);
      const file = path.join(archiveDir(root), `${room.id}.md`);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('聊天归档不是独立的普通文件');
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
      fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_APPEND | (recovered && receipt ? fs.constants.O_RDWR : fs.constants.O_WRONLY) | (fs.constants.O_NOFOLLOW || 0), 0o600);
      if (recovered && receipt && fs.readFileSync(fd, 'utf8').includes(receipt)) continue;
      const header = fs.fstatSync(fd).size === 0 ? `# ${room.name.replace(/[\r\n]+/g, ' ')}\n` : '';
      fs.writeFileSync(fd, header + entry + receipt);
      if (receipt) fs.fsyncSync(fd);
    } catch (err) {
      errors.push({ cwd, error: err.message });
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return errors;
}
