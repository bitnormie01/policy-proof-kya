// Drives the agent the way an AI does: as a separate process, through its MCP tools and nothing else.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT } from './world.js';

export interface AgentProcess {
  call<T>(tool: string, args?: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

export async function startAgent(env: Record<string, string>): Promise<AgentProcess> {
  const client = new Client({ name: 'demo-driver', version: '0.1.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', `${ROOT}apps/agent/src/mcp.ts`],
    cwd: ROOT,
    env: { ...process.env as Record<string, string>, ...env },
    stderr: 'inherit',
  }));
  return {
    async call<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 180_000 });
      const text = (result.content as Array<{ text?: string }>)[0]?.text ?? '';
      if (result.isError) throw new Error(`${tool}: ${text}`);
      return JSON.parse(text) as T;
    },
    close: () => client.close(),
  };
}
