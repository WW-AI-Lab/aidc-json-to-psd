import fs from 'fs/promises';
import path from 'path';

/**
 * Session级别的资源存储管理
 * 
 * 功能特性：
 * - Session隔离：每个Session独立的资源空间
 * - 双阶段TTL：未读取30天 / 已读取3天自动过期
 * - LRU淘汰：超过数量限制时淘汰最久未访问的资源
 * - 自动清理：定期扫描清理过期资源
 * - 完整销毁：Session关闭时清理所有资源和文件
 * - 持久化：元数据持久化到磁盘，服务重启后可恢复
 */
export class SessionResourceStore {
  constructor(sessionId, options = {}) {
    this.sessionId = sessionId;
    this.resources = new Map(); // uri -> ResourceMetadata
    
    // 配置项
    this.maxResources = options.maxResources || 50;
    this.unreadTTL = options.unreadTTL || 30 * 24 * 3600 * 1000; // 30天
    this.readTTL = options.readTTL || 3 * 24 * 3600 * 1000; // 3天
    this.cleanupInterval = options.cleanupInterval || 60 * 60 * 1000; // 1小时
    
    this.cleanupTimer = null;
    this.metadataPath = path.join(process.cwd(), 'output', sessionId, '.metadata.json');
    this.needsPersist = false; // 标记是否需要持久化
    
    console.log(`[SessionResourceStore] Created for session: ${sessionId}`);
    console.log(`[SessionResourceStore] Config: maxResources=${this.maxResources}, unreadTTL=${this.unreadTTL}ms, readTTL=${this.readTTL}ms`);
  }

  /**
   * 添加资源
   * @param {Object} resource - 资源元数据
   * @param {string} resource.uri - 资源URI
   * @param {string} resource.path - 文件路径
   * @param {string} resource.name - 文件名
   * @param {string} resource.mimeType - MIME类型
   */
  addResource(resource) {
    // 检查数量限制
    if (this.resources.size >= this.maxResources) {
      console.log(`[SessionResourceStore] Resource limit reached (${this.maxResources}), evicting oldest`);
      this.evictOldest();
    }
    
    // 初始化资源元数据
    const now = Date.now();
    resource.sessionId = this.sessionId;
    resource.createdAt = now;
    resource.firstReadAt = null; // 尚未被读取
    resource.lastAccessedAt = now;
    
    // 设置初始过期时间（30天，未读取状态）
    resource.expiresAt = now + this.unreadTTL;
    resource.hasBeenRead = false;
    
    this.resources.set(resource.uri, resource);
    
    const expireDays = Math.round(this.unreadTTL / (24 * 3600 * 1000));
    console.log(`[SessionResourceStore] Added: ${resource.uri} (expires in ${expireDays} days if unread)`);
    
    // 持久化元数据
    this.persistMetadata();
    
    // 启动清理定时器
    this.startCleanupTimer();
  }

  /**
   * 获取资源（验证Session归属，检查过期）
   * @param {string} uri - 资源URI
   * @returns {Object|null} 资源元数据或null
   */
  getResource(uri) {
    const resource = this.resources.get(uri);
    if (!resource) {
      return null;
    }
    
    // 检查是否过期
    if (this.isExpired(resource)) {
      const reason = resource.hasBeenRead ? 'read-3day-expired' : 'unread-30day-expired';
      console.log(`[SessionResourceStore] Resource expired: ${uri} (${reason})`);
      this.removeResource(uri);
      return null;
    }
    
    // 更新访问时间（LRU）
    resource.lastAccessedAt = Date.now();
    
    return resource;
  }

  /**
   * 标记资源已读取（触发3天TTL）
   * @param {string} uri - 资源URI
   */
  markAsRead(uri) {
    const resource = this.resources.get(uri);
    if (!resource) {
      console.warn(`[SessionResourceStore] Cannot mark as read: resource not found: ${uri}`);
      return;
    }
    
    if (resource.hasBeenRead) {
      // 已经标记过，不重复处理
      return;
    }
    
    const now = Date.now();
    resource.firstReadAt = now;
    resource.hasBeenRead = true;
    
    // 🔑 关键：更新过期时间为3天后
    resource.expiresAt = now + this.readTTL;
    
    const expireDays = Math.round(this.readTTL / (24 * 3600 * 1000));
    console.log(`[SessionResourceStore] Marked as read: ${uri} (will expire in ${expireDays} days)`);
    
    // 持久化元数据变更
    this.persistMetadata();
  }

  /**
   * 检查资源是否过期
   * @param {Object} resource - 资源元数据
   * @returns {boolean}
   */
  isExpired(resource) {
    return resource.expiresAt < Date.now();
  }

  /**
   * 移除资源并删除文件
   * @param {string} uri - 资源URI
   */
  async removeResource(uri) {
    const resource = this.resources.get(uri);
    if (!resource) return;
    
    // 删除文件
    try {
      await fs.unlink(resource.path);
      console.log(`[SessionResourceStore] Deleted file: ${resource.path}`);
    } catch (error) {
      // 文件可能已被删除或不存在
      if (error.code !== 'ENOENT') {
        console.error(`[SessionResourceStore] Failed to delete file: ${error.message}`);
      }
    }
    
    // 从Map中移除
    this.resources.delete(uri);
    console.log(`[SessionResourceStore] Removed resource: ${uri}`);
    
    // 持久化元数据变更
    this.persistMetadata();
  }

  /**
   * LRU淘汰最旧资源
   */
  async evictOldest() {
    let oldestUri = null;
    let oldestTime = Infinity;
    
    for (const [uri, resource] of this.resources) {
      if (resource.lastAccessedAt < oldestTime) {
        oldestTime = resource.lastAccessedAt;
        oldestUri = uri;
      }
    }
    
    if (oldestUri) {
      console.log(`[SessionResourceStore] Evicting oldest resource: ${oldestUri} (last accessed: ${new Date(oldestTime).toISOString()})`);
      await this.removeResource(oldestUri);
    }
  }

  /**
   * 清理过期资源
   */
  async cleanupExpired() {
    const expired = [];
    
    for (const [uri, resource] of this.resources) {
      if (this.isExpired(resource)) {
        const reason = resource.hasBeenRead ? 'read-3day' : 'unread-30day';
        expired.push({ uri, reason, name: resource.name });
      }
    }
    
    if (expired.length > 0) {
      console.log(`[SessionResourceStore] Cleaning up ${expired.length} expired resources for session ${this.sessionId}:`);
      for (const { uri, reason, name } of expired) {
        console.log(`  - ${name} (${reason})`);
        await this.removeResource(uri);
      }
    }
  }

  /**
   * 启动定时清理
   */
  startCleanupTimer() {
    if (this.cleanupTimer) return;
    
    console.log(`[SessionResourceStore] Starting cleanup timer (interval: ${this.cleanupInterval}ms)`);
    
    this.cleanupTimer = setInterval(async () => {
      await this.cleanupExpired();
    }, this.cleanupInterval);
    
    // 防止定时器阻止进程退出
    this.cleanupTimer.unref();
  }

  /**
   * 停止定时清理
   */
  stopCleanupTimer() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
      console.log(`[SessionResourceStore] Stopped cleanup timer for session ${this.sessionId}`);
    }
  }

  /**
   * 获取资源统计信息
   * @returns {Object} 统计信息
   */
  getStats() {
    const now = Date.now();
    let readCount = 0;
    let unreadCount = 0;
    let expiringSoon = 0; // 24小时内将过期
    
    for (const resource of this.resources.values()) {
      if (resource.hasBeenRead) {
        readCount++;
      } else {
        unreadCount++;
      }
      
      const timeToExpire = resource.expiresAt - now;
      if (timeToExpire < 24 * 3600 * 1000 && timeToExpire > 0) {
        expiringSoon++;
      }
    }
    
    return {
      total: this.resources.size,
      read: readCount,
      unread: unreadCount,
      expiringSoon,
      maxResources: this.maxResources
    };
  }

  /**
   * 获取所有资源列表
   * @returns {Array} 资源元数据数组
   */
  listResources() {
    return Array.from(this.resources.values());
  }

  /**
   * 持久化元数据到磁盘（立即执行，不等待）
   * 使用立即执行的Promise，避免阻塞主流程
   */
  persistMetadata() {
    // 立即执行，但不等待完成
    (async () => {
      try {
        const metadata = {
          sessionId: this.sessionId,
          version: '1.3.0',
          persistedAt: new Date().toISOString(),
          resources: Array.from(this.resources.values()).map(r => ({
            uri: r.uri,
            name: r.name,
            path: r.path,
            mimeType: r.mimeType,
            createdAt: r.createdAt,
            expiresAt: r.expiresAt,
            hasBeenRead: r.hasBeenRead,
            firstReadAt: r.firstReadAt,
            lastAccessedAt: r.lastAccessedAt
          }))
        };
        
        // 确保目录存在
        const dir = path.dirname(this.metadataPath);
        await fs.mkdir(dir, { recursive: true });
        
        // 写入元数据
        await fs.writeFile(this.metadataPath, JSON.stringify(metadata, null, 2));
        
        console.log(`[SessionResourceStore] Persisted metadata for session ${this.sessionId} (${metadata.resources.length} resources)`);
      } catch (error) {
        console.error(`[SessionResourceStore] Failed to persist metadata: ${error.message}`);
      }
    })().catch(err => {
      // 双重保险：捕获任何未处理的错误
      console.error(`[SessionResourceStore] Unhandled error in persistMetadata: ${err.message}`);
    });
  }

  /**
   * 从磁盘恢复元数据
   * @returns {Promise<boolean>} 是否成功恢复
   */
  async restoreMetadata() {
    try {
      const data = await fs.readFile(this.metadataPath, 'utf-8');
      const metadata = JSON.parse(data);
      
      console.log(`[SessionResourceStore] Restoring metadata for session ${this.sessionId} (${metadata.resources.length} resources)`);
      
      // 恢复资源
      for (const r of metadata.resources) {
        // 验证文件是否仍然存在
        try {
          await fs.access(r.path);
          
          // 检查是否已过期
          if (r.expiresAt < Date.now()) {
            console.log(`[SessionResourceStore] Skipping expired resource during restore: ${r.name}`);
            // 删除过期文件
            await fs.unlink(r.path).catch(() => {});
            continue;
          }
          
          // 恢复到内存
          this.resources.set(r.uri, r);
          console.log(`[SessionResourceStore] Restored resource: ${r.name} (${r.hasBeenRead ? 'read' : 'unread'})`);
        } catch (error) {
          console.log(`[SessionResourceStore] Skipping missing file during restore: ${r.name}`);
        }
      }
      
      console.log(`[SessionResourceStore] Restored ${this.resources.size} resources for session ${this.sessionId}`);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.log(`[SessionResourceStore] No metadata file found for session ${this.sessionId}, starting fresh`);
      } else {
        console.error(`[SessionResourceStore] Failed to restore metadata: ${error.message}`);
      }
      return false;
    }
  }

  /**
   * 销毁Session资源（清理所有资源和文件）
   */
  async destroy() {
    console.log(`[SessionResourceStore] Destroying all resources for session ${this.sessionId}`);
    
    // 停止定时器
    this.stopCleanupTimer();
    
    // 删除所有资源和文件
    const resourceUris = Array.from(this.resources.keys());
    for (const uri of resourceUris) {
      await this.removeResource(uri);
    }
    
    // 删除Session目录（包括.metadata.json）
    const sessionDir = path.join(process.cwd(), 'output', this.sessionId);
    try {
      await fs.rm(sessionDir, { recursive: true, force: true });
      console.log(`[SessionResourceStore] Deleted session directory: ${sessionDir}`);
    } catch (error) {
      // 目录可能不存在或已被删除
      if (error.code !== 'ENOENT') {
        console.error(`[SessionResourceStore] Failed to delete session directory: ${error.message}`);
      }
    }
    
    console.log(`[SessionResourceStore] Session ${this.sessionId} destroyed successfully`);
  }
}

