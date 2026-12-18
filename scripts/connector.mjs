import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function connector(root, command = process.execPath) {
  return {
    type: 'stdio', command,
    args: [path.resolve(root, 'mcp', 'metaontic-video-server.mjs')],
    env: {},
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  console.log(JSON.stringify({ mcpServers: { 'metaontic-video': connector(root) } }, null, 2));
}
