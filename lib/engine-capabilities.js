// 这里描述 ClawChat 当前调用方式的上限。账号、具体模型及 CLI 版本也会限制可用功能。
export const engineCapabilities = [
  { mode: 'codex', name: 'ChatGPT · Codex', session: 'native-fork', steer: 'live', approval: 'project', attachments: 'image-input', usage: 'codex' },
  { mode: 'claude', name: 'Claude Code', session: 'native-fork', steer: 'live', approval: 'project', attachments: 'image-input', usage: 'anthropic' },
  { mode: 'deepseek', name: 'DeepSeek · Claude Code', session: 'native-fork', steer: 'live', approval: 'project', attachments: 'model-vision', usage: 'anthropic' },
  { mode: 'glm', name: 'GLM · Claude Code', session: 'native-fork', steer: 'live', approval: 'project', attachments: 'model-vision', usage: 'anthropic' },
  { mode: 'api', name: 'API · Claude Code', session: 'native-fork', steer: 'live', approval: 'project', attachments: 'model-vision', usage: 'upstream' },
  { mode: 'gemini-stream', name: 'Gemini · Antigravity CLI', session: 'native-text-side', steer: 'queued', approval: 'policy', attachments: 'image-path', usage: 'agy' },
  { mode: 'gemini-acp', name: 'Gemini · Antigravity ACP', session: 'native', steer: 'queued', approval: 'project', attachments: 'acp-images', usage: 'acp' },
  { mode: 'gemini-api', name: 'Gemini API · Gemini CLI', session: 'import', steer: 'next', approval: 'policy', attachments: 'image-file', usage: 'gemini' },
  { mode: 'dsh', name: 'DeepSeek Harness', session: 'native', steer: 'queued', approval: 'project', attachments: 'acp-images', usage: 'acp' },
  { mode: 'doubao', name: '豆包 · Doubao CLI', session: 'native', steer: 'queued', approval: 'project', attachments: 'acp-images', usage: 'acp' },
  { mode: 'kimi', name: 'Kimi Code CLI', session: 'native', steer: 'queued', approval: 'project', attachments: 'acp-images', usage: 'acp' },
  { mode: 'workbuddy', name: 'WorkBuddy', session: 'native', steer: 'queued', approval: 'project', attachments: 'acp-images', usage: 'credits' },
  { mode: 'cursor', name: 'Cursor', session: 'native-copy', steer: 'next', approval: 'policy', attachments: 'image-path', usage: 'cursor' },
  { mode: 'grok-acp', name: 'Grok · ACP', session: 'native', steer: 'interject', approval: 'policy', attachments: 'image-path', usage: 'grok' },
  { mode: 'grok-stream', name: 'Grok · CLI', session: 'native-fork', steer: 'next', approval: 'policy', attachments: 'image-path', usage: 'anthropic' },
];
