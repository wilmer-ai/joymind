import { withWorkspaceWrite } from './locks.js';
export { withWorkspaceWrite } from './locks.js';
import { ToolRuntime } from '@joymind/core';
import type { ToolCallRequest, ToolContext, ToolDefinition, ToolResult } from '@joymind/core';
import { createFileTools } from './fs.js';
import { createShellTool } from './shell.js';

export function executeTool(definitions: ToolDefinition[], request: ToolCallRequest, context: ToolContext): Promise<ToolResult> {
  return new ToolRuntime(definitions, withWorkspaceWrite).execute(
    request,
    context,
    definitions.map((tool) => tool.name),
  );
}

export function createBuiltinTools(): ToolDefinition[] {
  return [...createFileTools(), createShellTool()];
}
export { projectContext } from './project.js';
export { checkpointDiff, restoreCheckpoint, workspaceWrites } from './fs.js';
export { McpServer, serverSchema, type ServerConfig } from './mcp/index.js';
