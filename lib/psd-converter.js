import { writePsdBuffer } from 'ag-psd';
import { downloadImage } from './image-downloader.js';
import { createTextLayer, getTextMetrics, resolveFontMapping } from './text-processor.js';
import fs from 'fs/promises';
import path from 'path';

/**
 * Core PSD converter class that handles the conversion from JSON layer data to PSD format
 */
export class PsdConverter {
  constructor(options = {}) {
    this.tempDir = path.join(process.cwd(), 'temp');
    // Allow custom output directory, default to 'output' in project root
    this.outputDir = options.outputDir || path.join(process.cwd(), 'output');
    
    // Configuration options
    this.options = {
      useEditableText: options.useEditableText !== false, // Default to true
      fallbackToRendered: options.fallbackToRendered !== false, // Default to true
      strictMode: options.strictMode !== false, // Default to true - strict validation and error handling
      ...options
    };

    this.fontUsage = new Map();
  }

  /**
   * Convert JSON data to PSD file
   * @param {Object} jsonData - The JSON canvas data
   * @param {string} outputPath - Output file path
   * @returns {Promise<Object>} Conversion result
   */
  async convertToPsd(jsonData, outputPath = 'output.psd') {
    try {
      // Reset font usage report for this run
      if (this.fontUsage && typeof this.fontUsage.clear === 'function') {
        this.fontUsage.clear();
      } else {
        this.fontUsage = new Map();
      }

      // Validate input data
      this.validateJsonData(jsonData);

      // Create directories if they don't exist
      await this.ensureDirectories();

      // Create PSD structure
      const psd = await this.createPsdStructure(jsonData);

      // Generate PSD buffer with invalidateTextLayers option
      // This forces Photoshop to redraw text layers on open
      const psdBuffer = writePsdBuffer(psd, { 
        logMissingFeatures: true 
      });

      // Write to file
      const fullOutputPath = path.resolve(this.outputDir, outputPath);
      await fs.writeFile(fullOutputPath, psdBuffer);

      return {
        success: true,
        message: 'PSD file created successfully',
        outputPath: fullOutputPath,
        layersProcessed: jsonData.layers.length,
        fileSize: psdBuffer.length,
        fontReport: this.buildFontReport()
      };
    } catch (error) {
      throw new Error(`PSD conversion failed: ${error.message}`);
    }
  }

  /**
   * Validate JSON data structure
   * @param {Object} jsonData - The JSON data to validate
   */
  validateJsonData(jsonData) {
    if (!jsonData) {
      throw new Error('JSON data is required');
    }

    if (!jsonData.width || !jsonData.height) {
      throw new Error('Canvas width and height are required');
    }

    if (!Array.isArray(jsonData.layers)) {
      throw new Error('Layers array is required');
    }

    if (jsonData.layers.length === 0) {
      throw new Error('At least one layer is required');
    }

    // Validate each layer
    jsonData.layers.forEach((layer, index) => {
      this.validateLayer(layer, index);
    });
  }

  /**
   * Validate individual layer structure
   * @param {Object} layer - Layer data to validate
   * @param {number} index - Layer index for error messages
   */
  validateLayer(layer, index) {
    const layerId = layer.id || layer.name || `Layer ${index}`;

    // Check common required fields
    if (!layer.type) {
      throw new Error(`Layer "${layerId}" (index ${index}): missing required field "type"`);
    }

    if (typeof layer.visible !== 'boolean') {
      throw new Error(`Layer "${layerId}" (index ${index}): missing or invalid required field "visible"`);
    }

    // opacity 是可选的，但如果提供了必须是有效值
    if (layer.opacity !== undefined && layer.opacity !== null) {
      if (typeof layer.opacity !== 'number' || layer.opacity < 0 || layer.opacity > 1) {
        throw new Error(`Layer "${layerId}" (index ${index}): invalid "opacity" field (must be a number between 0 and 1, got ${typeof layer.opacity}: ${layer.opacity})`);
      }
    }

    // Type-specific validation
    switch (layer.type) {
      case 'image':
        this.validateImageLayer(layer, layerId, index);
        break;
      case 'text':
        this.validateTextLayer(layer, layerId, index);
        break;
      default:
        throw new Error(`Layer "${layerId}" (index ${index}): unknown layer type "${layer.type}"`);
    }
  }

  /**
   * Validate image layer specific fields
   * @param {Object} layer - Image layer data
   * @param {string} layerId - Layer identifier for error messages
   * @param {number} index - Layer index for error messages
   */
  validateImageLayer(layer, layerId, index) {
    if (!layer.src || typeof layer.src !== 'string') {
      throw new Error(`Image layer "${layerId}" (index ${index}): missing or invalid required field "src"`);
    }

    // Validate URL format
    try {
      new URL(layer.src);
    } catch (error) {
      throw new Error(`Image layer "${layerId}" (index ${index}): invalid URL format in "src" field: ${layer.src}`);
    }

    if (typeof layer.width !== 'number' || layer.width <= 0) {
      throw new Error(`Image layer "${layerId}" (index ${index}): missing or invalid required field "width" (must be a positive number)`);
    }

    if (typeof layer.height !== 'number' || layer.height <= 0) {
      throw new Error(`Image layer "${layerId}" (index ${index}): missing or invalid required field "height" (must be a positive number)`);
    }

    if (typeof layer.left !== 'number') {
      throw new Error(`Image layer "${layerId}" (index ${index}): missing or invalid required field "left" (must be a number)`);
    }

    if (typeof layer.top !== 'number') {
      throw new Error(`Image layer "${layerId}" (index ${index}): missing or invalid required field "top" (must be a number)`);
    }
  }

  /**
   * Validate text layer specific fields
   * @param {Object} layer - Text layer data
   * @param {string} layerId - Layer identifier for error messages
   * @param {number} index - Layer index for error messages
   */
  validateTextLayer(layer, layerId, index) {
    if (!layer.content || typeof layer.content !== 'string') {
      throw new Error(`Text layer "${layerId}" (index ${index}): missing or invalid required field "content"`);
    }

    if (layer.content.trim().length === 0) {
      throw new Error(`Text layer "${layerId}" (index ${index}): "content" field cannot be empty`);
    }

    if (typeof layer.fontSize !== 'number' || layer.fontSize <= 0) {
      throw new Error(`Text layer "${layerId}" (index ${index}): missing or invalid required field "fontSize" (must be a positive number)`);
    }

    if (typeof layer.left !== 'number') {
      throw new Error(`Text layer "${layerId}" (index ${index}): missing or invalid required field "left" (must be a number)`);
    }

    if (typeof layer.top !== 'number') {
      throw new Error(`Text layer "${layerId}" (index ${index}): missing or invalid required field "top" (must be a number)`);
    }
  }

  /**
   * Ensure required directories exist
   */
  async ensureDirectories() {
    await fs.mkdir(this.tempDir, { recursive: true });
    await fs.mkdir(this.outputDir, { recursive: true });
  }

  /**
   * Create PSD structure from JSON data
   * @param {Object} jsonData - The JSON canvas data
   * @returns {Promise<Object>} PSD structure
   */
  async createPsdStructure(jsonData) {
    const psd = {
      width: jsonData.width,
      height: jsonData.height,
      children: []
    };

    // Sort layers by zIndex to maintain proper layer order
    const sortedLayers = this.sortLayersByZIndex(jsonData.layers);

    // Process each layer
    for (const layer of sortedLayers) {
      try {
        const psdLayer = await this.processLayer(layer);
        if (psdLayer) {
          // processLayer可能返回单个图层或图层数组（文本图层返回2个）
          if (Array.isArray(psdLayer)) {
            psd.children.push(...psdLayer);
          } else {
            psd.children.push(psdLayer);
          }
        }
      } catch (error) {
        const layerId = layer.id || layer.name || 'unknown';
        const errorMsg = `Failed to process layer "${layerId}": ${error.message}`;
        
        if (this.options.strictMode) {
          // In strict mode, throw error immediately
          throw new Error(errorMsg);
        } else {
          // In non-strict mode, log warning and continue
          console.warn(errorMsg);
        }
      }
    }

    return psd;
  }

  /**
   * Sort layers by zIndex
   * @param {Array} layers - Array of layer objects
   * @returns {Array} Sorted layers
   */
  sortLayersByZIndex(layers) {
    return [...layers].sort((a, b) => {
      const zIndexA = a.zIndex || 0;
      const zIndexB = b.zIndex || 0;
      return zIndexA - zIndexB;
    });
  }

  /**
   * Parse background color
   * @param {string} backgroundColor - Background color string
   * @returns {Object} Color object
   */
  parseBackgroundColor(backgroundColor) {
    if (backgroundColor.startsWith('#')) {
      const hex = backgroundColor.replace('#', '');
      return {
        r: parseInt(hex.substr(0, 2), 16),
        g: parseInt(hex.substr(2, 2), 16),
        b: parseInt(hex.substr(4, 2), 16),
        a: 255
      };
    }
    return { r: 255, g: 255, b: 255, a: 255 }; // Default white
  }

  /**
   * Process individual layer
   * @param {Object} layer - Layer data
   * @returns {Promise<Object|null>} PSD layer or null if failed
   */
  async processLayer(layer) {
    if (!layer.visible) {
      return null; // Skip invisible layers
    }

    const baseLayer = this.createBaseLayer(layer);

    switch (layer.type) {
      case 'image':
        return await this.processImageLayer(baseLayer, layer);
      case 'text':
        if (this.options.useEditableText) {
          return await this.processEditableTextLayer(baseLayer, layer);
        } else {
          return await this.processRenderedTextLayer(baseLayer, layer);
        }
      default:
        console.warn(`Unknown layer type: ${layer.type}`);
        return null;
    }
  }

  /**
   * Create base layer properties
   * @param {Object} layer - Layer data
   * @returns {Object} Base layer properties
   */
  createBaseLayer(layer) {
    // Generate meaningful layer name
    let layerName = layer.name || layer.id || 'Unnamed Layer';
    if (layer.type === 'text' && layer.content) {
      layerName = layer.content.substring(0, 30) + (layer.content.length > 30 ? '...' : '');
    } else if (layer.type === 'image' && layer.src) {
      const urlParts = layer.src.split('/');
      const filename = urlParts[urlParts.length - 1].split('?')[0];
      layerName = filename || 'Image Layer';
    }
    
    let width = layer.width || 0;
    let height = layer.height || 0;
    let left, top;
    
    // 重要：文本图层和图像图层使用不同的坐标处理方式
    if (layer.type === 'text') {
      // 文本图层：JSON中的坐标经过分析，top是正确的，left需要根据textAlign调整
      // 经过诊断分析，JSON的top坐标就是正确的顶部坐标
      top = Math.round(layer.top || 0);
      
      // left坐标需要根据textAlign进行调整
      // 从诊断数据看，存在一定的偏移，我们先使用原始left作为基准
      // 注意：这里我们暂时保留原始逻辑，在processEditableTextLayer中会重新计算
      const centerX = layer.left || 0;
      left = Math.round(centerX - width / 2);
      
    } else {
      // 图像图层：保持原有的中心点转换逻辑（因为图像图层是正确的）
      const centerX = layer.left || 0;
      const centerY = layer.top || 0;
      left = Math.round(centerX - width / 2);
      top = Math.round(centerY - height / 2);
    }
    
    // 处理 opacity：如果未提供或无效，默认为 1（完全不透明）
    let opacity = 1;
    if (typeof layer.opacity === 'number' && layer.opacity >= 0 && layer.opacity <= 1) {
      opacity = layer.opacity;
    }
    
    return {
      name: layerName,
      left: left,
      top: top,
      right: left + width,
      bottom: top + height,
      opacity: Math.round(opacity * 255),
      visible: layer.visible !== false,
      blendMode: this.getBlendMode(layer.blendMode),
      transform: this.createTransform(layer),
      // 保存原始layer引用，供后续使用
      _originalLayer: layer
    };
  }

  /**
   * Get blend mode
   * @param {string} blendMode - Blend mode string
   * @returns {string} PSD blend mode
   */
  getBlendMode(blendMode) {
    const blendModes = {
      'normal': 'normal',
      'multiply': 'multiply',
      'screen': 'screen',
      'overlay': 'overlay',
      'soft-light': 'softLight',
      'hard-light': 'hardLight',
      'color-dodge': 'colorDodge',
      'color-burn': 'colorBurn',
      'darken': 'darken',
      'lighten': 'lighten',
      'difference': 'difference',
      'exclusion': 'exclusion'
    };
    return blendModes[blendMode] || 'normal';
  }

  /**
   * Create transform matrix for general layers
   * @param {Object} layer - Layer data
   * @returns {Object} Transform matrix
   */
  createTransform(layer) {
    const scaleX = layer.scaleX || 1;
    const scaleY = layer.scaleY || 1;
    const rotate = (layer.rotate || 0) * Math.PI / 180; // Convert to radians
    const flipX = layer.flipX ? -1 : 1;
    const flipY = layer.flipY ? -1 : 1;

    // Create transformation matrix
    const cos = Math.cos(rotate);
    const sin = Math.sin(rotate);

    return {
      xx: cos * scaleX * flipX,
      xy: -sin * scaleX * flipX,
      yx: sin * scaleY * flipY,
      yy: cos * scaleY * flipY,
      tx: layer.left || 0,
      ty: layer.top || 0
    };
  }

  /**
   * Create transform matrix specifically for text layers
   * @param {Object} layer - Layer data
   * @param {Object} baseLayer - Base layer properties
   * @returns {Array} Transform matrix array for ag-psd text
   */
  createTextTransform(layer, baseLayer) {
    const scaleX = layer.scaleX || 1;
    const scaleY = layer.scaleY || 1;
    const rotate = (layer.rotate || 0) * Math.PI / 180;
    const flipX = layer.flipX ? -1 : 1;
    const flipY = layer.flipY ? -1 : 1;

    const cos = Math.cos(rotate);
    const sin = Math.sin(rotate);

    // ag-psd expects transform as [xx, xy, yx, yy, tx, ty]
    return [
      cos * scaleX * flipX,      // xx
      -sin * scaleX * flipX,     // xy  
      sin * scaleY * flipY,      // yx
      cos * scaleY * flipY,      // yy
      baseLayer.left,            // tx
      baseLayer.top              // ty
    ];
  }

  /**
   * Process image layer
   * @param {Object} baseLayer - Base layer properties
   * @param {Object} layer - Layer data
   * @returns {Promise<Object|null>} Image layer or null
   */
  async processImageLayer(baseLayer, layer) {
    if (!layer.src) {
      const error = new Error('Image layer missing src URL');
      if (this.options.strictMode) {
        throw error;
      }
      console.warn(error.message);
      return null;
    }

    try {
      const imageData = await downloadImage(layer.src, this.tempDir);
      
      // Import canvas for proper image handling
      const { createCanvas, loadImage } = await import('canvas');
      
      // Create a proper canvas with the downloaded image
      const canvas = createCanvas(imageData.width, imageData.height);
      const ctx = canvas.getContext('2d');
      
      // Load and draw the image onto the canvas
      const img = await loadImage(imageData.buffer);
      ctx.drawImage(img, 0, 0, imageData.width, imageData.height);
      
      return {
        name: baseLayer.name,
        left: baseLayer.left,
        top: baseLayer.top,
        right: baseLayer.left + imageData.width,
        bottom: baseLayer.top + imageData.height,
        opacity: baseLayer.opacity,
        visible: baseLayer.visible,
        blendMode: baseLayer.blendMode,
        canvas: canvas
      };
    } catch (error) {
      const errorMsg = `Failed to download or process image from "${layer.src}": ${error.message}`;
      if (this.options.strictMode) {
        throw new Error(errorMsg);
      }
      console.warn(errorMsg);
      return null;
    }
  }

  /**
   * Process text layer as rendered image (fallback method)
   * @param {Object} baseLayer - Base layer properties
   * @param {Object} layer - Layer data
   * @returns {Object|null} Text layer or null
   */
  /**
   * Process editable text layer (primary method)
   * 返回两个图层：可编辑文本图层（显示）+ 栅格化文本图层（隐藏备份）
   * @param {Object} baseLayer - Base layer properties
   * @param {Object} layer - Layer data
   * @returns {Array|null} 包含两个图层的数组，或null
   */
  async processEditableTextLayer(baseLayer, layer) {
    if (!layer.content) {
      const error = new Error('Text layer missing content');
      if (this.options.strictMode) {
        throw error;
      }
      console.warn(error.message);
      return null;
    }

    try {
      const metrics = getTextMetrics(layer);
      const resolvedWidth = layer.width || Math.ceil(metrics.estimatedWidth);
      const resolvedHeight = layer.height || Math.ceil(metrics.estimatedHeight);

      const fontInfo = resolveFontMapping(layer.fontFamily || 'Arial', layer.fontWeight || 'normal', layer.fontStyle || 'normal');
      this.trackFontUsage(fontInfo);

      // 关键修复：为文本图层计算正确的位置
      // 从诊断分析得知：
      // 1. JSON的top坐标是正确的顶部坐标
      // 2. JSON的left坐标需要根据实际情况调整
      // 3. 栅格化图层的位置是正确的参考
      
      // 使用与栅格化图层相同的位置计算逻辑
      // 栅格化图层使用 baseLayer.left/top，我们也使用相同的
      const frame = {
        left: baseLayer.left,
        top: baseLayer.top,
        right: baseLayer.left + resolvedWidth,
        bottom: baseLayer.top + resolvedHeight
      };

      const editableText = createTextLayer({
        ...layer,
        width: resolvedWidth,
        height: resolvedHeight,
        psFontName: fontInfo.psFontName
      }, frame);

      // 关键修复：为文本图层创建实际渲染的文本canvas
      // Photoshop需要看到实际的像素数据才会显示图层
      const { createCanvas } = await import('canvas');
      const textCanvas = createCanvas(resolvedWidth, resolvedHeight);
      const ctx = textCanvas.getContext('2d');
      
      // 渲染实际的文本内容到canvas
      const fontSize = parseFloat(layer.fontSize) || parseFloat(layer.originalFontSize) || 16;
      const fontFamily = layer.fontFamily || 'Arial';
      const fontWeight = layer.fontWeight || 'normal';
      const fontStyle = layer.fontStyle || 'normal';
      const textAlign = layer.textAlign || 'left';
      const color = this.parseTextColor(layer.color);
      
      ctx.clearRect(0, 0, resolvedWidth, resolvedHeight);
      ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
      ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`;
      ctx.textBaseline = 'top';
      ctx.textAlign = textAlign;
      
      // 计算文本绘制位置
      let textX = 0;
      if (textAlign === 'center') {
        textX = resolvedWidth / 2;
      } else if (textAlign === 'right') {
        textX = resolvedWidth;
      }
      
      // 绘制文本
      ctx.fillText(layer.content, textX, 0);

      // 文本图层：使用正确的边界框，并添加渲染的canvas
      const editableLayer = {
        name: `${baseLayer.name}`,
        left: frame.left,
        top: frame.top,
        right: frame.right,
        bottom: frame.bottom,
        opacity: baseLayer.opacity,
        visible: baseLayer.visible,  // 文本图层默认可见
        blendMode: baseLayer.blendMode,
        transform: baseLayer.transform,
        canvas: textCanvas,  // 添加实际渲染的文本canvas
        text: editableText
      };

      // ========================================================================
      // 栅格化备份图层（已临时禁用 - 文本图层显示正常后不再需要）
      // 如需启用，取消下面代码的注释
      // ========================================================================
      /*
      // 栅格化备份图层：使用相同的frame确保位置一致
      const rasterBaseLayer = {
        ...baseLayer,
        name: `${baseLayer.name} [Raster Backup]`,
        left: frame.left,
        top: frame.top,
        right: frame.right,
        bottom: frame.bottom,
        visible: false  // 备份图层默认隐藏
      };

      const rasterizedLayer = await this.processRenderedTextLayer(rasterBaseLayer, {
        ...layer,
        width: resolvedWidth,
        height: resolvedHeight
      });

      if (Array.isArray(rasterizedLayer)) {
        console.warn('Unexpected array returned for raster backup. Using first element.');
      }

      const backupLayer = rasterizedLayer ? {
        ...rasterizedLayer,
        name: `${baseLayer.name} [Raster Backup]`,
        visible: false,
        opacity: baseLayer.opacity,
        blendMode: baseLayer.blendMode
      } : null;

      if (backupLayer) {
        return [editableLayer, backupLayer];
      }
      */

      // 直接返回可编辑文本图层（不包含栅格化备份）
      return editableLayer;
      
    } catch (error) {
      console.warn(`Failed to create editable text layer: ${error.message}`);
      // Fallback to rendered text layer if enabled
      if (this.options.fallbackToRendered) {
        console.log(`Falling back to rendered text layer for: "${layer.content}"`);
        return await this.processRenderedTextLayer(baseLayer, layer);
      }
      return null;
    }
  }

  /**
   * Process text layer as rendered image (fallback method)
   * @param {Object} baseLayer - Base layer properties
   * @param {Object} layer - Layer data
   * @returns {Object|null} Text layer or null
   */
  async processRenderedTextLayer(baseLayer, layer) {
    if (!layer.content) {
      const error = new Error('Text layer missing content');
      if (this.options.strictMode) {
        throw error;
      }
      console.warn(error.message);
      return null;
    }

    try {
      // Import canvas for text rendering
      const { createCanvas } = await import('canvas');
      
      // Parse text properties
      const fontSize = parseFloat(layer.fontSize) || parseFloat(layer.originalFontSize) || 16;
      const fontFamily = layer.fontFamily || 'Arial';
      const fontWeight = layer.fontWeight || 'normal';
      const fontStyle = layer.fontStyle || 'normal';
      const textAlign = layer.textAlign || 'left';
      const color = this.parseTextColor(layer.color);
      
      // Calculate text dimensions
      const width = layer.width || Math.max(200, layer.content.length * fontSize * 0.6);
      const height = layer.height || Math.max(fontSize * 1.2, 20);
      
      // Create canvas for text rendering
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d');
      
      // Set font style
      const fontStr = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
      ctx.font = fontStr;
      ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`;
      ctx.textBaseline = 'top';
      ctx.textAlign = textAlign;
      
      // Calculate text position based on alignment
      let textX = 0;
      if (textAlign === 'center') {
        textX = width / 2;
      } else if (textAlign === 'right') {
        textX = width;
      }
      
      // Clear canvas with transparent background
      ctx.clearRect(0, 0, width, height);
      
      // Draw text
      ctx.fillText(layer.content, textX, 0);
      
      return {
        name: baseLayer.name,
        left: baseLayer.left,
        top: baseLayer.top,
        right: baseLayer.left + width,
        bottom: baseLayer.top + height,
        opacity: baseLayer.opacity,
        visible: baseLayer.visible,
        blendMode: baseLayer.blendMode,
        canvas: canvas
      };
    } catch (error) {
      console.warn(`Failed to process text layer: ${error.message}`);
      return null;
    }
  }

  trackFontUsage(fontInfo) {
    if (!fontInfo) return;

    const key = fontInfo.requestedFamily || 'Unknown';
    let record = this.fontUsage.get(key);

    if (!record) {
      record = {
        requestedFamily: key,
        occurrences: 0,
        resolvedFont: fontInfo.psFontName,
        fallbackApplied: false,
        matchedVariant: fontInfo.matchedVariant || null,
        notes: new Set()
      };
    }

    record.occurrences += 1;
    record.resolvedFont = fontInfo.psFontName;
    if (fontInfo.matchedVariant) {
      record.matchedVariant = fontInfo.matchedVariant;
    }

    if (fontInfo.fallbackApplied) {
      if (!record.fallbackApplied && fontInfo.message) {
        console.warn(`⚠️ ${fontInfo.message}`);
      }
      record.fallbackApplied = true;
      if (fontInfo.message) {
        record.notes.add(fontInfo.message);
      }
    }

    this.fontUsage.set(key, record);
  }

  buildFontReport() {
    return Array.from(this.fontUsage.values()).map(record => ({
      requestedFamily: record.requestedFamily,
      matchedVariant: record.matchedVariant,
      resolvedFont: record.resolvedFont,
      fallbackApplied: record.fallbackApplied,
      occurrences: record.occurrences,
      messages: Array.from(record.notes || [])
    }));
  }

  /**
   * Parse text color with comprehensive format support
   * @param {string} colorStr - Color string (hex, rgb, rgba)
   * @returns {Object} RGBA color object
   */
  parseTextColor(colorStr) {
    if (!colorStr || typeof colorStr !== 'string') {
      return { r: 0, g: 0, b: 0, a: 1 };
    }

    // Remove whitespace
    colorStr = colorStr.trim();

    // Hex color
    if (colorStr.startsWith('#')) {
      const hex = colorStr.replace('#', '');
      
      if (hex.length === 3) {
        // Short hex (#RGB)
        return {
          r: parseInt(hex[0] + hex[0], 16),
          g: parseInt(hex[1] + hex[1], 16),
          b: parseInt(hex[2] + hex[2], 16),
          a: 1
        };
      } else if (hex.length === 6) {
        // Full hex (#RRGGBB)
        return {
          r: parseInt(hex.substr(0, 2), 16),
          g: parseInt(hex.substr(2, 2), 16),
          b: parseInt(hex.substr(4, 2), 16),
          a: 1
        };
      } else if (hex.length === 8) {
        // Full hex with alpha (#RRGGBBAA)
        return {
          r: parseInt(hex.substr(0, 2), 16),
          g: parseInt(hex.substr(2, 2), 16),
          b: parseInt(hex.substr(4, 2), 16),
          a: parseInt(hex.substr(6, 2), 16) / 255
        };
      }
    }

    // RGB/RGBA color
    const rgbMatch = colorStr.match(/rgba?\(([^)]+)\)/);
    if (rgbMatch) {
      const values = rgbMatch[1].split(',').map(v => parseFloat(v.trim()));
      return {
        r: Math.round(values[0]) || 0,
        g: Math.round(values[1]) || 0,
        b: Math.round(values[2]) || 0,
        a: values[3] !== undefined ? values[3] : 1
      };
    }

    // Named colors (basic set)
    const namedColors = {
      'black': { r: 0, g: 0, b: 0, a: 1 },
      'white': { r: 255, g: 255, b: 255, a: 1 },
      'red': { r: 255, g: 0, b: 0, a: 1 },
      'green': { r: 0, g: 128, b: 0, a: 1 },
      'blue': { r: 0, g: 0, b: 255, a: 1 },
      'yellow': { r: 255, g: 255, b: 0, a: 1 },
      'cyan': { r: 0, g: 255, b: 255, a: 1 },
      'magenta': { r: 255, g: 0, b: 255, a: 1 },
      'transparent': { r: 0, g: 0, b: 0, a: 0 }
    };

    const namedColor = namedColors[colorStr.toLowerCase()];
    if (namedColor) {
      return namedColor;
    }

    // Default to black
    return { r: 0, g: 0, b: 0, a: 1 };
  }

  /**
   * Clean up temporary files
   */
  async cleanup() {
    try {
      const files = await fs.readdir(this.tempDir);
      for (const file of files) {
        await fs.unlink(path.join(this.tempDir, file));
      }
    } catch (error) {
      console.warn('Failed to cleanup temp files:', error.message);
    }
  }
}
