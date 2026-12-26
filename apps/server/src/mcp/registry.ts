import { performance } from 'node:perf_hooks';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import { getCurrentTiming, setTimingOperation } from '../utils/requestTiming.js';
import { getMcpContext } from './context.js';
import { buildToolErrorResult, buildToolSuccessResult, mapToolError } from './errors.js';
import { addToCartTool } from './tools/addToCart.js';
import { cancelOrderTool } from './tools/cancelOrder.js';
import { getMenuTool } from './tools/getMenu.js';
import { placeOrderTool } from './tools/placeOrder.js';
import { previewOrderTool } from './tools/previewOrder.js';
import { searchRestaurantsTool } from './tools/searchRestaurants.js';
import { trackOrderTool } from './tools/trackOrder.js';
import { viewCartTool } from './tools/viewCart.js';

async function executeWithTelemetry<TSchema extends z.ZodType>(
  toolName: string,
  schema: TSchema,
  execute: (input: z.infer<TSchema>) => Promise<Record<string, unknown>>,
  rawArgs: unknown,
): Promise<CallToolResult> {
  const ctx = getMcpContext();
  const startMs = performance.now();
  const timingStore = getCurrentTiming();
  const dbCountBefore = timingStore?.dbRequestCount ?? 0;
  const dbDurationBefore = timingStore?.dbDurationMs ?? 0;

  setTimingOperation(`mcp:${toolName}`);

  try {
    // Explicit parse enforces .strict() rejection even if a client bypasses schema checks.
    const parsed = schema.parse(rawArgs);
    const output = await execute(parsed);
    const durationMs = Math.round((performance.now() - startMs) * 100) / 100;

    ctx.logger.info(
      {
        requestId: ctx.requestId,
        toolName,
        durationMs,
        success: true,
        authMethod: ctx.auth.authMethod,
        dbRequestCount: (timingStore?.dbRequestCount ?? 0) - dbCountBefore,
        dbDurationMs: Math.round(((timingStore?.dbDurationMs ?? 0) - dbDurationBefore) * 100) / 100,
      },
      'MCP tool executed',
    );

    return buildToolSuccessResult(output);
  } catch (err) {
    const mapped = mapToolError(err, ctx.requestId);
    const durationMs = Math.round((performance.now() - startMs) * 100) / 100;

    ctx.logger.warn(
      {
        requestId: ctx.requestId,
        toolName,
        durationMs,
        success: false,
        errorCode: mapped.code,
        authMethod: ctx.auth.authMethod,
        dbRequestCount: (timingStore?.dbRequestCount ?? 0) - dbCountBefore,
        dbDurationMs: Math.round(((timingStore?.dbDurationMs ?? 0) - dbDurationBefore) * 100) / 100,
      },
      'MCP tool rejected',
    );

    return buildToolErrorResult(mapped);
  }
}

/**
 * Registers the exact 8 Twiggy Genie MCP tools on a fresh per-request McpServer.
 * Every tool invokes shared backend commerce services directly without internal HTTP hops.
 */
export function registerAllMcpTools(server: McpServer): void {
  server.registerTool(
    searchRestaurantsTool.name,
    {
      title: searchRestaurantsTool.title,
      description: searchRestaurantsTool.description,
      inputSchema: searchRestaurantsTool.inputSchema,
      annotations: searchRestaurantsTool.annotations,
    },
    (args) =>
      executeWithTelemetry(
        searchRestaurantsTool.name,
        searchRestaurantsTool.inputSchema,
        searchRestaurantsTool.execute,
        args,
      ),
  );

  server.registerTool(
    getMenuTool.name,
    {
      title: getMenuTool.title,
      description: getMenuTool.description,
      inputSchema: getMenuTool.inputSchema,
      annotations: getMenuTool.annotations,
    },
    (args) =>
      executeWithTelemetry(getMenuTool.name, getMenuTool.inputSchema, getMenuTool.execute, args),
  );

  server.registerTool(
    addToCartTool.name,
    {
      title: addToCartTool.title,
      description: addToCartTool.description,
      inputSchema: addToCartTool.inputSchema,
      annotations: addToCartTool.annotations,
    },
    (args) =>
      executeWithTelemetry(
        addToCartTool.name,
        addToCartTool.inputSchema,
        addToCartTool.execute,
        args,
      ),
  );

  server.registerTool(
    viewCartTool.name,
    {
      title: viewCartTool.title,
      description: viewCartTool.description,
      inputSchema: viewCartTool.inputSchema,
      annotations: viewCartTool.annotations,
    },
    (args) =>
      executeWithTelemetry(viewCartTool.name, viewCartTool.inputSchema, viewCartTool.execute, args),
  );

  server.registerTool(
    previewOrderTool.name,
    {
      title: previewOrderTool.title,
      description: previewOrderTool.description,
      inputSchema: previewOrderTool.inputSchema,
      annotations: previewOrderTool.annotations,
    },
    (args) =>
      executeWithTelemetry(
        previewOrderTool.name,
        previewOrderTool.inputSchema,
        previewOrderTool.execute,
        args,
      ),
  );

  server.registerTool(
    placeOrderTool.name,
    {
      title: placeOrderTool.title,
      description: placeOrderTool.description,
      inputSchema: placeOrderTool.inputSchema,
      annotations: placeOrderTool.annotations,
    },
    (args) =>
      executeWithTelemetry(
        placeOrderTool.name,
        placeOrderTool.inputSchema,
        placeOrderTool.execute,
        args,
      ),
  );

  server.registerTool(
    trackOrderTool.name,
    {
      title: trackOrderTool.title,
      description: trackOrderTool.description,
      inputSchema: trackOrderTool.inputSchema,
      annotations: trackOrderTool.annotations,
    },
    (args) =>
      executeWithTelemetry(
        trackOrderTool.name,
        trackOrderTool.inputSchema,
        trackOrderTool.execute,
        args,
      ),
  );

  server.registerTool(
    cancelOrderTool.name,
    {
      title: cancelOrderTool.title,
      description: cancelOrderTool.description,
      inputSchema: cancelOrderTool.inputSchema,
      annotations: cancelOrderTool.annotations,
    },
    (args) =>
      executeWithTelemetry(
        cancelOrderTool.name,
        cancelOrderTool.inputSchema,
        cancelOrderTool.execute,
        args,
      ),
  );
}
