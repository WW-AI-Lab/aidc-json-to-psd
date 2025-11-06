import axios from 'axios';
import sharp from 'sharp';
import fs from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';

/**
 * Image downloader and processor for PSD conversion
 */
export class ImageDownloader {
  constructor() {
    this.cache = new Map();
    this.downloadTimeout = 30000; // 30 seconds
    this.maxFileSize = 50 * 1024 * 1024; // 50MB
    this.supportedFormats = ['jpeg', 'jpg', 'png', 'gif', 'webp', 'bmp', 'tiff'];
  }

  /**
   * Download and process image from URL
   * @param {string} url - Image URL
   * @param {string} tempDir - Temporary directory for caching
   * @param {Object} options - Processing options
   * @returns {Promise<Object>} Image data with buffer and metadata
   */
  async downloadImage(url, tempDir, options = {}) {
    try {
      // Generate cache key from URL
      const cacheKey = this.generateCacheKey(url);
      
      // Check cache first
      if (this.cache.has(cacheKey)) {
        console.log(`Using cached image: ${url}`);
        return this.cache.get(cacheKey);
      }

      console.log(`Downloading image: ${url}`);
      
      // Download image
      const response = await this.fetchImage(url);
      
      // Validate image
      await this.validateImage(response.data);
      
      // Process image
      const processedImage = await this.processImage(response.data, options);
      
      // Cache result
      this.cache.set(cacheKey, processedImage);
      
      // Save to temp file if needed
      if (tempDir) {
        await this.saveToTemp(processedImage, cacheKey, tempDir);
      }
      
      return processedImage;
    } catch (error) {
      throw new Error(`Failed to download image from ${url}: ${error.message}`);
    }
  }

  /**
   * Fetch image from URL with proper headers and timeout
   * @param {string} url - Image URL
   * @returns {Promise<Object>} Axios response
   */
  async fetchImage(url) {
    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: this.downloadTimeout,
      maxContentLength: this.maxFileSize,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        'Accept-Encoding': 'gzip, deflate, br',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache'
      },
      validateStatus: (status) => status >= 200 && status < 300
    });

    return response;
  }

  /**
   * Validate downloaded image
   * @param {Buffer} imageBuffer - Image buffer
   */
  async validateImage(imageBuffer) {
    if (!imageBuffer || imageBuffer.length === 0) {
      throw new Error('Empty image data received');
    }

    if (imageBuffer.length > this.maxFileSize) {
      throw new Error(`Image too large: ${imageBuffer.length} bytes (max: ${this.maxFileSize})`);
    }

    try {
      // Use sharp to validate image format
      const metadata = await sharp(imageBuffer).metadata();
      
      if (!metadata.format) {
        throw new Error('Invalid image format');
      }

      if (!this.supportedFormats.includes(metadata.format.toLowerCase())) {
        throw new Error(`Unsupported image format: ${metadata.format}`);
      }

      if (!metadata.width || !metadata.height) {
        throw new Error('Invalid image dimensions');
      }

      if (metadata.width > 8192 || metadata.height > 8192) {
        throw new Error(`Image dimensions too large: ${metadata.width}x${metadata.height} (max: 8192x8192)`);
      }

    } catch (error) {
      if (error.message.includes('Input buffer contains unsupported image format')) {
        throw new Error('Unsupported or corrupted image format');
      }
      throw error;
    }
  }

  /**
   * Process image for PSD compatibility
   * @param {Buffer} imageBuffer - Raw image buffer
   * @param {Object} options - Processing options
   * @returns {Promise<Object>} Processed image data
   */
  async processImage(imageBuffer, options = {}) {
    try {
      let sharpInstance = sharp(imageBuffer);
      
      // Get original metadata
      const metadata = await sharpInstance.metadata();
      
      // Apply resize if specified
      if (options.width || options.height) {
        sharpInstance = sharpInstance.resize(options.width, options.height, {
          fit: options.fit || 'contain',
          background: { r: 0, g: 0, b: 0, alpha: 0 } // Transparent background
        });
      }

      // Ensure RGBA format for PSD compatibility
      sharpInstance = sharpInstance.ensureAlpha().raw();
      
      // Get processed buffer and info
      const { data, info } = await sharpInstance.toBuffer({ resolveWithObject: true });
      
      // Convert to PNG for ag-psd compatibility
      const pngBuffer = await sharp(data, {
        raw: {
          width: info.width,
          height: info.height,
          channels: info.channels
        }
      }).png().toBuffer();

      return {
        buffer: pngBuffer,
        width: info.width,
        height: info.height,
        channels: info.channels,
        format: 'png',
        originalFormat: metadata.format,
        originalWidth: metadata.width,
        originalHeight: metadata.height,
        hasAlpha: info.channels === 4
      };
    } catch (error) {
      throw new Error(`Image processing failed: ${error.message}`);
    }
  }

  /**
   * Generate cache key from URL
   * @param {string} url - Image URL
   * @returns {string} Cache key
   */
  generateCacheKey(url) {
    return createHash('md5').update(url).digest('hex');
  }

  /**
   * Save processed image to temporary file
   * @param {Object} imageData - Processed image data
   * @param {string} cacheKey - Cache key for filename
   * @param {string} tempDir - Temporary directory
   */
  async saveToTemp(imageData, cacheKey, tempDir) {
    try {
      await fs.mkdir(tempDir, { recursive: true });
      const tempPath = path.join(tempDir, `${cacheKey}.png`);
      await fs.writeFile(tempPath, imageData.buffer);
      imageData.tempPath = tempPath;
    } catch (error) {
      console.warn(`Failed to save temp file: ${error.message}`);
    }
  }

  /**
   * Clear cache
   */
  clearCache() {
    this.cache.clear();
  }

  /**
   * Get cache size
   * @returns {number} Number of cached items
   */
  getCacheSize() {
    return this.cache.size;
  }

  /**
   * Download multiple images concurrently
   * @param {Array<string>} urls - Array of image URLs
   * @param {string} tempDir - Temporary directory
   * @param {Object} options - Processing options
   * @returns {Promise<Array<Object>>} Array of image data objects
   */
  async downloadMultipleImages(urls, tempDir, options = {}) {
    const maxConcurrent = options.maxConcurrent || 5;
    const results = [];
    
    // Process in batches to avoid overwhelming the server
    for (let i = 0; i < urls.length; i += maxConcurrent) {
      const batch = urls.slice(i, i + maxConcurrent);
      const batchPromises = batch.map(async (url, index) => {
        try {
          const imageData = await this.downloadImage(url, tempDir, options);
          return { url, imageData, index: i + index, success: true };
        } catch (error) {
          console.warn(`Failed to download image ${url}:`, error.message);
          return { url, error: error.message, index: i + index, success: false };
        }
      });
      
      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults);
    }
    
    return results;
  }
}

// Export singleton instance and individual functions for convenience
const imageDownloader = new ImageDownloader();

export const downloadImage = (url, tempDir, options) => 
  imageDownloader.downloadImage(url, tempDir, options);

export const downloadMultipleImages = (urls, tempDir, options) => 
  imageDownloader.downloadMultipleImages(urls, tempDir, options);

export const clearImageCache = () => imageDownloader.clearCache();

export default imageDownloader;
