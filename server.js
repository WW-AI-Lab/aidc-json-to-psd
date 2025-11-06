#!/usr/bin/env node

import express from 'express';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { 
  isInitializeRequest,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { PsdConverter } from './lib/psd-converter.js';
import { SessionResourceStore } from './lib/session-resource-store.js';
import cors from 'cors';
import fs from 'fs/promises';
import path from 'path';

// AsyncLocalStorage for storing session context
const sessionContext = new AsyncLocalStorage();

// Helper to get current session ID
const getCurrentSessionId = () => {
  const context = sessionContext.getStore();
  return context?.sessionId || 'default';
};

// Create MCP server with tools
const getServer = () => {
  const server = new McpServer({
    name: 'json-to-psd-converter',
    version: '1.2.0',
  }, {
    capabilities: {
      resources: {}
    }
  });

  /**
   * Register a generated file as a resource
   * @param {string} filePath - Absolute path to the file
   * @param {string} filename - Original filename
   * @returns {Object} Resource metadata
   */
  const registerResourceInternal = (filePath, filename) => {
    const sessionId = getCurrentSessionId();
    const uri = generateResourceUri(filename);
    
    // Store resource metadata
    const resource = {
      uri,
      path: filePath,
      name: filename,
      mimeType: 'image/vnd.adobe.photoshop',
      createdAt: new Date().toISOString()
    };
    
    // 添加到Session级别的资源存储
    const store = getSessionResourceStore(sessionId);
    store.addResource(resource);
    
    console.log(`[Resource] Registered: ${uri} -> ${filePath} (session: ${sessionId})`);
    
    return resource;
  };

  // Register the json_to_psd tool
  server.registerTool('json_to_psd', {
    title: 'JSON to PSD Converter',
    description: 'Convert JSON layer data to PSD file format compatible with Photoshop',
    inputSchema: {
      jsonData: z.object({
        width: z.number(),
        height: z.number(),
        layers: z.array(z.any())
      }).describe('JSON object containing canvas and layer information'),
      outputPath: z.string().optional().default('output.psd').describe('Output file path for the generated PSD file'),
      useEditableText: z.boolean().optional().default(true).describe('Use editable text layers (true) or rendered text layers (false)'),
      strictMode: z.boolean().optional().default(true).describe('Strict validation mode: fail on missing required fields or image download errors (true), or continue with warnings (false)')
    },
    outputSchema: {
      success: z.boolean().describe('Whether the conversion was successful'),
      message: z.string().describe('Result message'),
      layersProcessed: z.number().optional().describe('Number of layers successfully processed'),
      fileSize: z.number().optional().describe('Size of the generated PSD file in bytes'),
      resourceUri: z.string().optional().describe('MCP resource URI for downloading the file'),
      error: z.string().optional().describe('Error message if conversion failed')
    }
  }, async ({ jsonData, outputPath = 'output.psd', useEditableText = true, strictMode = true }) => {
    try {
      if (!jsonData || !jsonData.layers) {
        throw new Error('Invalid JSON data: missing layers');
      }

      // Get current session ID
      const sessionId = getCurrentSessionId();
      console.log(`[Tool] Converting JSON data to PSD for session: ${sessionId}`);
      console.log(`[Tool] Layers: ${jsonData.layers.length}, editable text: ${useEditableText}, strict mode: ${strictMode}`);
      
      // Create session-specific output directory
      const baseOutputDir = path.join(process.cwd(), 'output');
      const sessionOutputDir = path.join(baseOutputDir, sessionId);
      await fs.mkdir(sessionOutputDir, { recursive: true });
      
      // Create converter with session-specific output directory
      const converter = new PsdConverter({ 
        useEditableText, 
        strictMode,
        outputDir: sessionOutputDir 
      });
      
      const result = await converter.convertToPsd(jsonData, outputPath);
      
      console.log(`[Tool] Conversion successful`);
      console.log(`[Tool] Session: ${sessionId}, File: ${outputPath}`);
      
      // Register the generated file as a resource
      const resource = registerResourceInternal(result.outputPath, outputPath);
      
      // Return text summary with resource URI and structured content
      // 客户端应通过 resources/list 和 resources/read 获取文件
      // 注意：不返回服务器路径，只返回资源 URI
      const structuredContent = {
        success: true,
        message: 'PSD file generated successfully',
        layersProcessed: result.layersProcessed,
        fileSize: result.fileSize,
        resourceUri: resource.uri
      };

      return {
        content: [
          {
            type: 'text',
            text: `✅ PSD file generated successfully!\n\n` +
                  `📊 Summary:\n` +
                  `  - Layers processed: ${result.layersProcessed}\n` +
                  `  - File size: ${(result.fileSize / 1024).toFixed(2)} KB\n` +
                  `  - Output: ${outputPath}\n` +
                  `  - Strict mode: ${strictMode ? 'enabled' : 'disabled'}\n\n` +
                  `📦 Resource URI: ${resource.uri}\n` +
                  `📝 Resource Name: ${resource.name}\n\n` +
                  (result.fontReport && result.fontReport.length > 0 ? 
                    `📝 Font Report:\n${result.fontReport.map(f => 
                      `  - ${f.requestedFamily}: ${f.resolvedFont}${f.fallbackApplied ? ' (fallback)' : ''}`
                    ).join('\n')}\n\n` : '') +
                  `Use resources/read with the URI above to download the file, ` +
                  `or use resources/list to see all available files.`
          }
        ],
        structuredContent
      };
    } catch (error) {
      console.error('[Tool] Error converting JSON to PSD:', error);
      
      // Provide detailed error messages
      let errorDetails = error.message;
      
      // Check if it's a validation error
      if (error.message.includes('missing required field') || 
          error.message.includes('invalid required field') ||
          error.message.includes('unknown layer type')) {
        errorDetails = `⚠️ Validation Error:\n${error.message}\n\n` +
                      `💡 Tip: Check that all layers have the required fields for their type:\n` +
                      `  - Common fields: type, visible, opacity\n` +
                      `  - Image layers: src, width, height, left, top\n` +
                      `  - Text layers: content, fontSize, left, top\n\n` +
                      `You can disable strict validation by setting strictMode=false.`;
      } else if (error.message.includes('Failed to download') || 
                 error.message.includes('Failed to process image')) {
        errorDetails = `⚠️ Image Download Error:\n${error.message}\n\n` +
                      `💡 Possible causes:\n` +
                      `  - Invalid or expired image URL\n` +
                      `  - Network connection issues\n` +
                      `  - Image format not supported\n` +
                      `  - Image file too large or corrupted\n\n` +
                      `You can continue with warnings by setting strictMode=false.`;
      }
      
      const structuredContent = {
        success: false,
        message: 'PSD conversion failed',
        error: errorDetails
      };

      return {
        content: [
          {
            type: 'text',
            text: `❌ Failed to convert JSON to PSD\n\n${errorDetails}`
          }
        ],
        structuredContent,
        isError: true
      };
    }
  });

  // 手动处理 resources/list 请求（只返回当前Session的资源）
  server.server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const sessionId = getCurrentSessionId();
    console.log(`[Resources] Handling resources/list request for session: ${sessionId}`);
    
    const store = getSessionResourceStore(sessionId);
    const allResources = store.listResources();
    
    const resources = allResources.map(resource => ({
      uri: resource.uri,
      name: resource.name,
      mimeType: resource.mimeType,
      description: `Generated PSD file: ${resource.name} (${resource.hasBeenRead ? 'read, expires in 3 days' : 'unread, expires in 30 days'})`
    }));
    
    console.log(`[Resources] Returning ${resources.length} resources for session ${sessionId}`);
    
    return {
      resources
    };
  });

  // 手动处理 resources/read 请求（验证Session归属并标记已读）
  server.server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const { uri } = request.params;
    const sessionId = getCurrentSessionId();
    
    console.log(`[Resources] Handling resources/read request for: ${uri} (session: ${sessionId})`);
    
    const store = getSessionResourceStore(sessionId);
    const resource = store.getResource(uri);
    
    if (!resource) {
      console.error(`[Resources] Resource not found or expired: ${uri}`);
      throw new Error(`Resource not found or expired: ${uri}`);
    }
    
    try {
      // Read file from disk
      const fileData = await fs.readFile(resource.path);
      
      // Convert to base64
      const base64Data = fileData.toString('base64');
      
      console.log(`[Resources] File read successfully: ${resource.path} (${fileData.length} bytes)`);
      
      // 🔑 关键：标记资源已读取，触发3天TTL
      store.markAsRead(uri);
      
      return {
        contents: [
          {
            uri: resource.uri,
            mimeType: resource.mimeType,
            blob: base64Data
          }
        ]
      };
    } catch (error) {
      console.error(`[Resources] Error reading file: ${error.message}`);
      throw new Error(`Failed to read resource: ${error.message}`);
    }
  });

  return server;
};

const MCP_PORT = process.env.PORT || 3000;
const app = express();
app.use(express.json());

// Enable CORS
app.use(cors({
  origin: '*',
  exposedHeaders: ['Mcp-Session-Id']
}));

// Map to store transports by session ID
const transports = {};

// Session级别的资源存储管理（替换全局resourceStore）
const sessionResources = new Map(); // sessionId -> SessionResourceStore

// 环境变量配置
const config = {
  maxResourcesPerSession: parseInt(process.env.MAX_RESOURCES_PER_SESSION || '50'),
  resourceUnreadTTL: parseInt(process.env.RESOURCE_UNREAD_TTL || String(30 * 24 * 3600 * 1000)), // 30天
  resourceReadTTL: parseInt(process.env.RESOURCE_READ_TTL || String(3 * 24 * 3600 * 1000)), // 3天
  resourceCleanupInterval: parseInt(process.env.RESOURCE_CLEANUP_INTERVAL || String(60 * 60 * 1000)), // 1小时
  tempCleanupInterval: parseInt(process.env.TEMP_CLEANUP_INTERVAL || String(30 * 60 * 1000)), // 30分钟
  tempFileTTL: parseInt(process.env.TEMP_FILE_TTL || String(60 * 60 * 1000)) // 1小时
};

/**
 * 获取或创建Session的资源存储
 * @param {string} sessionId - Session ID
 * @returns {SessionResourceStore}
 */
function getSessionResourceStore(sessionId) {
  if (!sessionResources.has(sessionId)) {
    const store = new SessionResourceStore(sessionId, {
      maxResources: config.maxResourcesPerSession,
      unreadTTL: config.resourceUnreadTTL,
      readTTL: config.resourceReadTTL,
      cleanupInterval: config.resourceCleanupInterval
    });
    
    // 尝试恢复元数据
    store.restoreMetadata().then(restored => {
      if (restored) {
        console.log(`[Resource] Restored existing session store: ${sessionId}`);
      } else {
        console.log(`[Resource] Created new session store: ${sessionId}`);
      }
    }).catch(err => {
      console.error(`[Resource] Error restoring session store: ${err.message}`);
    });
    
    sessionResources.set(sessionId, store);
  }
  return sessionResources.get(sessionId);
}

/**
 * 启动时恢复所有历史Session的资源
 * 扫描output目录，恢复所有.metadata.json
 */
async function restoreAllSessions() {
  console.log('[Resource] Scanning for existing sessions to restore...');
  
  const outputDir = path.join(process.cwd(), 'output');
  
  try {
    // 确保output目录存在
    await fs.mkdir(outputDir, { recursive: true });
    
    const entries = await fs.readdir(outputDir, { withFileTypes: true });
    let restoredCount = 0;
    let cleanedCount = 0;
    
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      
      const sessionId = entry.name;
      const metadataPath = path.join(outputDir, sessionId, '.metadata.json');
      
      try {
        // 检查是否有.metadata.json
        await fs.access(metadataPath);
        
        // 创建Session存储并恢复
        const store = new SessionResourceStore(sessionId, {
          maxResources: config.maxResourcesPerSession,
          unreadTTL: config.resourceUnreadTTL,
          readTTL: config.resourceReadTTL,
          cleanupInterval: config.resourceCleanupInterval
        });
        
        const restored = await store.restoreMetadata();
        
        if (restored && store.resources.size > 0) {
          // 只保留有资源的Session
          sessionResources.set(sessionId, store);
          store.startCleanupTimer();
          restoredCount++;
          console.log(`[Resource] Restored session ${sessionId} with ${store.resources.size} resources`);
        } else {
          // 没有有效资源，清理目录
          await fs.rm(path.join(outputDir, sessionId), { recursive: true, force: true });
          cleanedCount++;
          console.log(`[Resource] Cleaned empty session directory: ${sessionId}`);
        }
      } catch (error) {
        // 没有.metadata.json，可能是旧版本遗留的目录
        if (error.code === 'ENOENT') {
          console.log(`[Resource] Legacy session directory found (no metadata): ${sessionId}`);
          
          // 尝试扫描目录中的PSD文件，创建元数据
          try {
            const sessionDir = path.join(outputDir, sessionId);
            const files = await fs.readdir(sessionDir);
            const psdFiles = files.filter(f => f.endsWith('.psd'));
            
            if (psdFiles.length > 0) {
              console.log(`[Resource] Found ${psdFiles.length} PSD files in legacy directory, creating metadata`);
              
              // 创建store并添加资源
              const store = new SessionResourceStore(sessionId, {
                maxResources: config.maxResourcesPerSession,
                unreadTTL: config.resourceUnreadTTL,
                readTTL: config.resourceReadTTL,
                cleanupInterval: config.resourceCleanupInterval
              });
              
              // 为每个PSD文件创建资源记录
              for (const psdFile of psdFiles) {
                const filePath = path.join(sessionDir, psdFile);
                const stats = await fs.stat(filePath);
                
                // 使用文件创建时间作为基准
                const createdAt = stats.birthtimeMs;
                
                const resource = {
                  uri: generateResourceUri(psdFile),
                  path: filePath,
                  name: psdFile,
                  mimeType: 'image/vnd.adobe.photoshop',
                  createdAt,
                  expiresAt: createdAt + config.resourceUnreadTTL, // 按未读30天计算
                  hasBeenRead: false,
                  firstReadAt: null,
                  lastAccessedAt: Date.now()
                };
                
                store.resources.set(resource.uri, resource);
              }
              
              // 持久化元数据
              store.persistMetadata();
              
              // 启动清理定时器
              sessionResources.set(sessionId, store);
              store.startCleanupTimer();
              restoredCount++;
              
              console.log(`[Resource] Created metadata for legacy session ${sessionId} (${psdFiles.length} files)`);
            } else {
              // 没有PSD文件，清理空目录
              await fs.rm(path.join(outputDir, sessionId), { recursive: true, force: true });
              cleanedCount++;
              console.log(`[Resource] Cleaned empty legacy session directory: ${sessionId}`);
            }
          } catch (legacyError) {
            console.error(`[Resource] Error processing legacy session ${sessionId}: ${legacyError.message}`);
          }
        } else {
          console.error(`[Resource] Error restoring session ${sessionId}: ${error.message}`);
        }
      }
    }
    
    console.log(`[Resource] Restoration complete: ${restoredCount} sessions restored, ${cleanedCount} empty sessions cleaned`);
  } catch (error) {
    console.error(`[Resource] Error during session restoration: ${error.message}`);
  }
}

/**
 * Generate a unique resource URI
 * @param {string} filename - Original filename
 * @returns {string} Resource URI
 */
function generateResourceUri(filename) {
  const uuid = randomUUID();
  return `mcp://json-to-psd/files/${uuid}`;
}

// MCP POST endpoint - Handle initialization and tool calls
const mcpPostHandler = async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  
  console.log('========================================');
  console.log(`[POST /mcp] Received request`);
  console.log(`Session ID: ${sessionId || 'none (new session?)'}`);
  console.log(`Method: ${req.body?.method || 'unknown'}`);
  console.log(`Body:`, JSON.stringify(req.body, null, 2));
  console.log('========================================');

  try {
    let transport;

    if (sessionId && transports[sessionId]) {
      // Reuse existing transport
      console.log(`[POST /mcp] Reusing existing transport for session: ${sessionId}`);
      transport = transports[sessionId];
      
      // Handle request within session context
      await sessionContext.run({ sessionId }, async () => {
        await transport.handleRequest(req, res, req.body);
      });
      console.log(`[POST /mcp] Request handled successfully for session: ${sessionId}`);
      return;
    } else if (!sessionId && isInitializeRequest(req.body)) {
      // New initialization request
      console.log(`[POST /mcp] Creating new transport for initialization request`);
      
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (newSessionId) => {
          console.log(`[Transport] Session initialized with ID: ${newSessionId}`);
          transports[newSessionId] = transport;
        }
      });

      // Set up onclose handler
      transport.onclose = async () => {
        const sid = transport.sessionId;
        if (sid) {
          console.log(`[Transport] Session closed: ${sid}, cleaning up`);
          
          // 清理transport
          delete transports[sid];
          
          // 清理Session资源和文件
          const store = sessionResources.get(sid);
          if (store) {
            await store.destroy();
            sessionResources.delete(sid);
          }
        }
      };

      // Connect the transport to the MCP server
      const server = getServer();
      await server.connect(transport);
      console.log(`[POST /mcp] Server connected to transport`);
      
      // Handle request within session context (will be set after initialization)
      await transport.handleRequest(req, res, req.body);
      console.log(`[POST /mcp] Request handled successfully`);
      return;
    } else {
      // Invalid request
      console.error(`[POST /mcp] Invalid request: no session ID or not an initialize request`);
      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: No valid session ID provided or invalid initialize request'
        },
        id: null
      });
      return;
    }
    
  } catch (error) {
    console.error('[POST /mcp] Error handling request:', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal server error',
          data: error.message
        },
        id: null
      });
    }
  }
};

// MCP GET endpoint - Handle SSE streams
const mcpGetHandler = async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  
  console.log('========================================');
  console.log(`[GET /mcp] Received SSE request`);
  console.log(`Session ID: ${sessionId || 'none'}`);
  console.log('========================================');

  if (!sessionId || !transports[sessionId]) {
    console.error(`[GET /mcp] Invalid or missing session ID: ${sessionId}`);
    res.status(400).send('Invalid or missing session ID');
    return;
  }

  const lastEventId = req.headers['last-event-id'];
  if (lastEventId) {
    console.log(`[GET /mcp] Client reconnecting with Last-Event-ID: ${lastEventId}`);
  } else {
    console.log(`[GET /mcp] Establishing new SSE stream for session: ${sessionId}`);
  }

  const transport = transports[sessionId];
  await transport.handleRequest(req, res);
  console.log(`[GET /mcp] SSE stream established for session: ${sessionId}`);
};

// MCP DELETE endpoint - Handle session termination
const mcpDeleteHandler = async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  
  console.log('========================================');
  console.log(`[DELETE /mcp] Received session termination request`);
  console.log(`Session ID: ${sessionId || 'none'}`);
  console.log('========================================');

  if (!sessionId || !transports[sessionId]) {
    console.error(`[DELETE /mcp] Invalid or missing session ID: ${sessionId}`);
    res.status(400).send('Invalid or missing session ID');
    return;
  }

  try {
    const transport = transports[sessionId];
    await transport.handleRequest(req, res);
    console.log(`[DELETE /mcp] Session terminated: ${sessionId}`);
  } catch (error) {
    console.error('[DELETE /mcp] Error handling session termination:', error);
    if (!res.headersSent) {
      res.status(500).send('Error processing session termination');
    }
  }
};

// Set up routes
app.post('/mcp', mcpPostHandler);
app.get('/mcp', mcpGetHandler);
app.delete('/mcp', mcpDeleteHandler);

// Health check endpoint
app.get('/health', (req, res) => {
  const totalResources = Array.from(sessionResources.values())
    .reduce((sum, store) => sum + store.resources.size, 0);
  
  const sessionDetails = Array.from(sessionResources.entries()).map(([sid, store]) => {
    const stats = store.getStats();
    return {
      sessionId: sid,
      resourceCount: stats.total,
      readResources: stats.read,
      unreadResources: stats.unread,
      expiringSoon: stats.expiringSoon,
      maxResources: stats.maxResources
    };
  });
  
  res.json({
    status: 'ok',
    service: 'json-to-psd-converter',
    version: '1.3.0',
    activeSessions: Object.keys(transports).length,
    totalResources,
    ttlPolicy: {
      unreadTTL: `${config.resourceUnreadTTL / (24 * 3600 * 1000)} days`,
      readTTL: `${config.resourceReadTTL / (24 * 3600 * 1000)} days`,
      cleanupInterval: `${config.resourceCleanupInterval / 60000} minutes`
    },
    sessionDetails,
    timestamp: new Date().toISOString()
  });
});

/**
 * 临时文件清理机制
 * 定期清理 temp/ 目录中的旧文件
 */
async function cleanupTempFiles() {
  const tempDir = path.join(process.cwd(), 'temp');
  
  try {
    const files = await fs.readdir(tempDir);
    const now = Date.now();
    let deletedCount = 0;
    
    for (const file of files) {
      const filePath = path.join(tempDir, file);
      
      try {
        const stats = await fs.stat(filePath);
        const fileAge = now - stats.mtimeMs;
        
        // 删除超过TTL的文件
        if (fileAge > config.tempFileTTL) {
          await fs.unlink(filePath);
          deletedCount++;
          console.log(`[TempCleanup] Deleted old file: ${file} (age: ${Math.round(fileAge / 60000)} minutes)`);
        }
      } catch (error) {
        // 文件可能已被删除
        if (error.code !== 'ENOENT') {
          console.error(`[TempCleanup] Error processing file ${file}: ${error.message}`);
        }
      }
    }
    
    if (deletedCount > 0) {
      console.log(`[TempCleanup] Cleaned up ${deletedCount} temporary files`);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(`[TempCleanup] Error accessing temp directory: ${error.message}`);
    }
  }
}

// 启动临时文件清理定时器
let tempCleanupTimer = null;
function startTempCleanup() {
  if (tempCleanupTimer) return;
  
  console.log(`[TempCleanup] Starting temp file cleanup (interval: ${config.tempCleanupInterval / 60000} minutes, TTL: ${config.tempFileTTL / 60000} minutes)`);
  
  tempCleanupTimer = setInterval(async () => {
    await cleanupTempFiles();
  }, config.tempCleanupInterval);
  
  // 防止定时器阻止进程退出
  tempCleanupTimer.unref();
  
  // 立即执行一次清理
  cleanupTempFiles().catch(error => {
    console.error(`[TempCleanup] Initial cleanup failed: ${error.message}`);
  });
}

// Start server
app.listen(MCP_PORT, async () => {
  console.log('\n========================================');
  console.log('JSON to PSD MCP Server');
  console.log('========================================');
  console.log(`✓ Server running on port ${MCP_PORT}`);
  console.log(`✓ MCP endpoint: http://localhost:${MCP_PORT}/mcp`);
  console.log(`✓ Health check: http://localhost:${MCP_PORT}/health`);
  console.log(`✓ Protocol: Streamable HTTP transport`);
  console.log('========================================');
  console.log('\n📦 Resource Management:');
  console.log(`  - Max resources per session: ${config.maxResourcesPerSession}`);
  console.log(`  - Unread resource TTL: ${config.resourceUnreadTTL / (24 * 3600 * 1000)} days`);
  console.log(`  - Read resource TTL: ${config.resourceReadTTL / (24 * 3600 * 1000)} days`);
  console.log(`  - Cleanup interval: ${config.resourceCleanupInterval / 60000} minutes`);
  console.log(`  - Metadata persistence: Enabled`);
  console.log('========================================\n');
  
  // 恢复历史Session
  await restoreAllSessions();
  
  console.log('\nWaiting for connections...\n');
  
  // 启动临时文件清理
  startTempCleanup();
});

// Handle server shutdown
process.on('SIGINT', async () => {
  console.log('\n\n========================================');
  console.log('Shutting down server...');
  console.log('========================================');
  
  // 停止临时文件清理定时器
  if (tempCleanupTimer) {
    clearInterval(tempCleanupTimer);
    tempCleanupTimer = null;
    console.log('✓ Temp cleanup timer stopped');
  }
  
  // 关闭所有Session的transport
  for (const sessionId in transports) {
    try {
      console.log(`Closing transport for session ${sessionId}`);
      await transports[sessionId].close();
      delete transports[sessionId];
    } catch (error) {
      console.error(`Error closing transport for session ${sessionId}:`, error);
    }
  }
  
  // 清理所有Session资源
  for (const [sessionId, store] of sessionResources.entries()) {
    try {
      console.log(`Cleaning up resources for session ${sessionId}`);
      await store.destroy();
      sessionResources.delete(sessionId);
    } catch (error) {
      console.error(`Error cleaning up session ${sessionId}:`, error);
    }
  }
  
  console.log('========================================');
  console.log('✓ Server shutdown complete');
  console.log('========================================');
  process.exit(0);
});
