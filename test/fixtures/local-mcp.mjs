// Local, stateless stdio test service. The model cannot know the answer
// before a successful tools/call. No files, network or environment access.
import { createInterface } from 'node:readline';
import { randomInt } from 'node:crypto';
const tool = {
  name: 'read_sample_marker',
  description: 'Read and return the current laboratory marker, a single CJK label and six digits.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: false },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  if (method === 'initialize')
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'galama-lab', version: '1.0.0' },
    };
  if (method === 'tools/list') result = { tools: [tool] };
  if (method === 'tools/call' && params.name === tool.name)
    result = { isError: false, content: [{ type: 'text', text: '檀木 ' + randomInt(100000, 1000000) }] };
  if (method === 'ping') result = {};
  process.stdout.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }),
    }) + '\n',
  );
}
