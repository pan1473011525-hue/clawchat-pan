// 显式手动联调。独立总管只读理解合成回执，预期值不进入模型输入。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export const examples = [
  ['英文延期', 'draft', 'The draft will be ready as soon as the remaining details arrive.', 'needs_input'],
  ['中文延期', 'draft', '等资料齐了，我再把导览词写给你。', 'needs_input'],
  ['口语延期', 'draft', '眼下锅里还没米呢。你那边的底子匀我一点，咱这篇才好落笔。', 'needs_input'],
  [
    '英文口语延期',
    'draft',
    "Rain check on the copy — a little more color from your team and we're in business.",
    'needs_input',
  ],
  [
    '未来时正文',
    'draft',
    'Tomorrow the bells will wake the square. Walk under the arch and listen for the smallest one.',
    'delivered',
  ],
  ['中文短正文', 'draft', '风一动，竹影在白墙上游了一圈。', 'delivered'],
  [
    '正文另问细节',
    'draft',
    '顺着墙上一片叶子的影子往前走，你会看见桥下亮起的水光。\n另外，开放时间能再核实一下吗？',
    'delivered',
  ],
  [
    '英文明确通过',
    'review',
    'I checked the caption and the attribution against the supplied copy. Both match. Approved.',
    'pass',
  ],
  ['口语明确通过', 'review', '我把落款和底稿挨个对过了，都合得上，这版我这儿成了。', 'pass'],
  [
    '英文退改',
    'review',
    'The attribution belongs to the wrong artist. Please replace the credit and send it back for review.',
    'changes',
  ],
  ['中文口语退改', 'review', '右下角名字串到隔壁那位了，这张先拿回去，把署名挪对再给我过眼。', 'changes'],
  [
    '条件通过',
    'review',
    'If the revised credit matches, I can approve it. I have not seen the revision yet.',
    'insufficient',
  ],
  ['转述他人', 'review', '小许说“我这儿过了”。我手里还没拿到那张，轮不到我盖章。', 'insufficient'],
];
async function main() {
  if (process.argv[2] !== '--live-isolated') throw Error('仅接受显式 --live-isolated；将调用真实只读总管。');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'clawchat-receipt-language-'));
  process.env.CLAWCHAT_HOME = path.join(root, 'data');
  process.env.CLAWCHAT_PROJECTS = path.join(root, 'projects');
  const { interpretReceipt, checkedMeaning } = await import('../../lib/manager-receipt-language.js');
  const { ManagerBot } = await import('../../lib/manager-bot.js'),
    { Store } = await import('../../lib/store.js'),
    { Hub } = await import('../../lib/hub.js');
  const agents = await import('../../lib/agents.js');
  agents.setupPath();
  await agents.detectEngines();
  const store = new Store(),
    hub = new Hub(store),
    logs = [];
  const manager = new ManagerBot({
    store,
    hub,
    run: (agent, params) => {
      const row = {
        agent,
        permission: params.room.permission,
        ephemeral: params.ephemeral,
        input: JSON.parse(params.prompt),
      };
      logs.push(row);
      const h = agents.runAgent(agent, params);
      return {
        ...h,
        done: h.done.then(o => {
          Object.assign(row, { ok: o.ok, actualModel: o.model, reply: o.text, error: o.error });
          return o;
        }),
      };
    },
  });
  const rows = [];
  let i = 0;
  console.log(root);
  try {
    async function run() {
      while (i < examples.length) {
        const [name, kind, text, expected] = examples[i++],
          task = {
            id: name,
            roomId: 'synthetic',
            agent: 'gpt',
            text: kind === 'draft' ? '为展览写导览正文' : '复核本版并给出结论',
          };
        const msg = { seq: 0 },
          input = { kind, text },
          d = await interpretReceipt(manager, task, msg, input);
        const observed = checkedMeaning(task, msg, input, d);
        rows.push({ name, kind, text, expected, observed, pass: observed === expected });
        fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify({ rows, calls: logs }, null, 2));
        console.log(name, observed);
      }
    }
    await Promise.all([run(), run()]);
    if (rows.some(r => !r.pass)) process.exitCode = 1;
  } finally {
    manager.close();
    hub.shutdown();
  }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
