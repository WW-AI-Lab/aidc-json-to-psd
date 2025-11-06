import { readPsd } from 'ag-psd';
import fs from 'fs/promises';
import path from 'path';

/**
 * PSD文件读取器，用于将PSD文件转换为JSON格式
 * 主要用于对比转换前后的文本图层信息
 */
export class PsdReader {
  constructor(options = {}) {
    this.options = {
      extractImages: options.extractImages !== false, // 是否提取图像数据
      extractTextDetails: options.extractTextDetails !== false, // 是否提取详细文本信息
      ...options
    };
  }

  /**
   * 读取PSD文件并转换为JSON格式
   * @param {string} psdFilePath - PSD文件路径
   * @returns {Promise<Object>} JSON格式的图层数据
   */
  async convertPsdToJson(psdFilePath) {
    try {
      // 读取PSD文件
      const psdBuffer = await fs.readFile(psdFilePath);
      
      // 解析PSD文件
      const psd = readPsd(psdBuffer, {
        skipLayerImageData: !this.options.extractImages,
        skipCompositeImageData: true,
        skipThumbnail: true
      });

      // 转换为JSON格式
      const jsonData = await this.convertPsdStructureToJson(psd);
      
      return {
        success: true,
        data: jsonData,
        message: 'PSD file successfully converted to JSON',
        layersFound: jsonData.layers.length
      };
    } catch (error) {
      throw new Error(`Failed to convert PSD to JSON: ${error.message}`);
    }
  }

  /**
   * 将PSD结构转换为JSON格式
   * @param {Object} psd - 解析后的PSD对象
   * @returns {Promise<Object>} JSON格式数据
   */
  async convertPsdStructureToJson(psd) {
    const jsonData = {
      id: this.generateId(),
      width: psd.width,
      height: psd.height,
      backgroundColor: 'transparent',
      layers: [],
      metadata: {
        colorMode: psd.colorMode,
        bitsPerChannel: psd.bitsPerChannel,
        version: psd.version,
        extractedAt: new Date().toISOString()
      }
    };

    // 处理图层
    if (psd.children && psd.children.length > 0) {
      for (let i = 0; i < psd.children.length; i++) {
        const layer = psd.children[i];
        const jsonLayer = await this.convertLayerToJson(layer, i);
        if (jsonLayer) {
          jsonData.layers.push(jsonLayer);
        }
      }
    }

    return jsonData;
  }

  /**
   * 将PSD图层转换为JSON格式
   * @param {Object} layer - PSD图层对象
   * @param {number} index - 图层索引
   * @returns {Promise<Object|null>} JSON格式的图层数据
   */
  async convertLayerToJson(layer, index) {
    if (!layer) return null;

    // 基础图层属性
    // 修复透明度：ag-psd 的 opacity 值范围是 0-255，需要转换为 0-1
    // 但如果值已经是 0-1 范围（<= 1），则直接使用
    let opacity = 1;
    if (layer.opacity !== undefined) {
      opacity = layer.opacity > 1 ? layer.opacity / 255 : layer.opacity;
    }
    
    const baseLayer = {
      id: this.generateId(),
      name: layer.name || `Layer ${index + 1}`,
      visible: layer.visible !== false,
      opacity: opacity,
      left: layer.left || 0,
      top: layer.top || 0,
      width: (layer.right || 0) - (layer.left || 0),
      height: (layer.bottom || 0) - (layer.top || 0),
      zIndex: index,
      blendMode: this.convertBlendMode(layer.blendMode),
      locked: layer.protectionFlags ? true : false
    };

    // 检测图层类型并处理
    if (layer.text) {
      return await this.processTextLayer(baseLayer, layer);
    } else if (layer.canvas || layer.imageData) {
      return await this.processImageLayer(baseLayer, layer);
    } else {
      // 其他类型图层
      return {
        ...baseLayer,
        type: 'unknown'
      };
    }
  }

  /**
   * 处理文本图层
   * @param {Object} baseLayer - 基础图层属性
   * @param {Object} layer - PSD文本图层
   * @returns {Promise<Object>} JSON格式的文本图层
   */
  async processTextLayer(baseLayer, layer) {
    const textData = layer.text;
    
    // 提取文本内容
    const content = textData.text || '';
    
    // 提取文本样式信息
    let fontSize = 16;
    let fontFamily = 'Arial';
    let fontWeight = 'normal';
    let fontStyle = 'normal';
    let color = '#000000';
    let textAlign = 'left';
    let textDecoration = 'none';

    // 从 textData.style 中提取样式信息（ag-psd 返回的格式）
    if (textData.style) {
      const style = textData.style;
      
      if (style.font) {
        if (style.font.name) {
          fontFamily = this.convertPsFontToWeb(style.font.name) || fontFamily;
        }
      }
      
      // fontSize 直接在 style 中
      if (style.fontSize !== undefined) {
        fontSize = style.fontSize;
      }
      
      if (style.fillColor) {
        color = this.convertPsColorToHex(style.fillColor);
      }
      
      if (style.strikethrough) {
        textDecoration = 'line-through';
      } else if (style.underline) {
        textDecoration = 'underline';
      }
    }
    
    // 也尝试从 styleRuns 中获取（如果有的话）
    if (textData.styleRuns && textData.styleRuns.length > 0) {
      const run = textData.styleRuns[0];
      if (run.style) {
        if (run.style.font && run.style.font.name) {
          fontFamily = this.convertPsFontToWeb(run.style.font.name) || fontFamily;
        }
        if (run.style.fontSize !== undefined) {
          fontSize = run.style.fontSize;
        }
        if (run.style.fillColor) {
          color = this.convertPsColorToHex(run.style.fillColor);
        }
      }
    }

    // 从 paragraphStyle 中提取对齐信息
    if (textData.paragraphStyle) {
      const paragraphStyle = textData.paragraphStyle;
      if (paragraphStyle.justification !== undefined) {
        // ag-psd 返回的是字符串格式 'left', 'center', 'right'
        textAlign = paragraphStyle.justification;
      }
    }
    
    // 也尝试从 paragraphStyleRuns 中获取
    if (textData.paragraphStyleRuns && textData.paragraphStyleRuns.length > 0) {
      const run = textData.paragraphStyleRuns[0];
      if (run.style && run.style.justification !== undefined) {
        textAlign = run.style.justification;
      }
    }

    return {
      ...baseLayer,
      type: 'text',
      content: content,
      fontSize: fontSize,
      originalFontSize: fontSize,
      fontFamily: fontFamily,
      fontWeight: fontWeight,
      fontStyle: fontStyle,
      color: color,
      textAlign: textAlign,
      textDecoration: textDecoration,
      backgroundColor: 'transparent',
      scaleX: 1,
      scaleY: 1,
      rotate: 0,
      flipX: false,
      flipY: false,
      // 添加详细的文本分析信息
      textAnalysis: this.options.extractTextDetails ? {
        characterCount: content.length,
        wordCount: content.split(/\s+/).filter(word => word.length > 0).length,
        lineCount: content.split('\n').length,
        hasSpecialChars: /[^\w\s]/.test(content),
        estimatedWidth: this.estimateTextWidth(content, fontSize, fontFamily),
        estimatedHeight: this.estimateTextHeight(content, fontSize)
      } : undefined
    };
  }

  /**
   * 处理图像图层
   * @param {Object} baseLayer - 基础图层属性
   * @param {Object} layer - PSD图像图层
   * @returns {Promise<Object>} JSON格式的图像图层
   */
  async processImageLayer(baseLayer, layer) {
    return {
      ...baseLayer,
      type: 'image',
      src: null, // PSD中的图像无法直接转换为URL
      scaleX: 1,
      scaleY: 1,
      rotate: 0,
      flipX: false,
      flipY: false,
      // 如果需要，可以在这里添加图像数据的base64编码
      imageData: this.options.extractImages && layer.canvas ? 
        this.canvasToBase64(layer.canvas) : null
    };
  }

  /**
   * 转换Photoshop字体名称为Web字体
   * @param {string} psFontName - Photoshop字体名称
   * @returns {string} Web字体名称
   */
  convertPsFontToWeb(psFontName) {
    if (!psFontName) return 'Arial';
    
    const fontMapping = {
      'ArialMT': 'Arial',
      'Arial-BoldMT': 'Arial',
      'Arial-ItalicMT': 'Arial',
      'Arial-BoldItalicMT': 'Arial',
      'Helvetica': 'Helvetica',
      'Helvetica-Bold': 'Helvetica',
      'TimesNewRomanPSMT': 'Times New Roman',
      'TimesNewRomanPS-BoldMT': 'Times New Roman',
      'TimesNewRomanPS-ItalicMT': 'Times New Roman',
      'TimesNewRomanPS-BoldItalicMT': 'Times New Roman',
      'CourierNewPSMT': 'Courier New',
      'CourierNewPS-BoldMT': 'Courier New',
      'Georgia': 'Georgia',
      'Verdana': 'Verdana',
      'PingFangSC-Regular': 'PingFang SC',
      'MicrosoftYaHei': 'Microsoft YaHei',
      'SimHei': 'SimHei',
      'SimSun': 'SimSun'
    };

    return fontMapping[psFontName] || psFontName.replace(/MT$|PS$/, '').replace(/-/g, ' ');
  }

  /**
   * 转换Photoshop颜色为十六进制
   * @param {Object} psColor - Photoshop颜色对象
   * @returns {string} 十六进制颜色值
   */
  convertPsColorToHex(psColor) {
    if (!psColor) return '#000000';
    
    let r, g, b;
    
    if (psColor.r !== undefined) {
      // RGB格式 (0-1范围)
      r = Math.round(psColor.r * 255);
      g = Math.round(psColor.g * 255);
      b = Math.round(psColor.b * 255);
    } else if (psColor.Values && psColor.Values.length >= 4) {
      // CMYK或其他格式
      r = Math.round(psColor.Values[1] * 255);
      g = Math.round(psColor.Values[2] * 255);
      b = Math.round(psColor.Values[3] * 255);
    } else {
      return '#000000';
    }
    
    // 确保值在0-255范围内
    r = Math.max(0, Math.min(255, r));
    g = Math.max(0, Math.min(255, g));
    b = Math.max(0, Math.min(255, b));
    
    // 转换为十六进制
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  }

  /**
   * 转换Photoshop文本对齐方式
   * @param {number} psAlignment - Photoshop对齐值
   * @returns {string} Web对齐方式
   */
  convertPsAlignment(psAlignment) {
    const alignments = {
      0: 'left',
      1: 'center',
      2: 'right',
      3: 'justify'
    };
    return alignments[psAlignment] || 'left';
  }

  /**
   * 转换Photoshop混合模式
   * @param {string} psBlendMode - Photoshop混合模式
   * @returns {string} Web混合模式
   */
  convertBlendMode(psBlendMode) {
    const blendModes = {
      'normal': 'normal',
      'multiply': 'multiply',
      'screen': 'screen',
      'overlay': 'overlay',
      'softLight': 'soft-light',
      'hardLight': 'hard-light',
      'colorDodge': 'color-dodge',
      'colorBurn': 'color-burn',
      'darken': 'darken',
      'lighten': 'lighten',
      'difference': 'difference',
      'exclusion': 'exclusion'
    };
    return blendModes[psBlendMode] || 'normal';
  }

  /**
   * 估算文本宽度
   * @param {string} text - 文本内容
   * @param {number} fontSize - 字体大小
   * @param {string} fontFamily - 字体族
   * @returns {number} 估算宽度
   */
  estimateTextWidth(text, fontSize, fontFamily) {
    // 简单的文本宽度估算
    const avgCharWidth = fontSize * 0.6; // 平均字符宽度约为字体大小的0.6倍
    return text.length * avgCharWidth;
  }

  /**
   * 估算文本高度
   * @param {string} text - 文本内容
   * @param {number} fontSize - 字体大小
   * @returns {number} 估算高度
   */
  estimateTextHeight(text, fontSize) {
    const lineCount = text.split('\n').length;
    const lineHeight = fontSize * 1.2; // 行高约为字体大小的1.2倍
    return lineCount * lineHeight;
  }

  /**
   * 将Canvas转换为Base64
   * @param {Object} canvas - Canvas对象
   * @returns {string|null} Base64编码的图像数据
   */
  canvasToBase64(canvas) {
    try {
      if (canvas && typeof canvas.toDataURL === 'function') {
        return canvas.toDataURL('image/png');
      }
      return null;
    } catch (error) {
      console.warn('Failed to convert canvas to base64:', error.message);
      return null;
    }
  }

  /**
   * 生成唯一ID
   * @returns {string} 唯一标识符
   */
  generateId() {
    return 'layer-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
  }

  /**
   * 比较两个JSON图层数据的差异
   * @param {Object} originalJson - 原始JSON数据
   * @param {Object} convertedJson - 转换后的JSON数据
   * @returns {Object} 差异报告
   */
  compareLayerData(originalJson, convertedJson) {
    const report = {
      summary: {
        originalLayers: originalJson.layers.length,
        convertedLayers: convertedJson.layers.length,
        textLayersOriginal: 0,
        textLayersConverted: 0,
        differences: []
      },
      layerComparisons: []
    };

    // 统计文本图层数量
    report.summary.textLayersOriginal = originalJson.layers.filter(l => l.type === 'text').length;
    report.summary.textLayersConverted = convertedJson.layers.filter(l => l.type === 'text').length;

    // 比较每个文本图层
    const originalTextLayers = originalJson.layers.filter(l => l.type === 'text');
    const convertedTextLayers = convertedJson.layers.filter(l => l.type === 'text');

    for (let i = 0; i < Math.max(originalTextLayers.length, convertedTextLayers.length); i++) {
      const original = originalTextLayers[i];
      const converted = convertedTextLayers[i];
      
      const comparison = this.compareTextLayer(original, converted, i);
      report.layerComparisons.push(comparison);
      
      if (comparison.hasDifferences) {
        report.summary.differences.push(`Layer ${i + 1}: ${comparison.differences.join(', ')}`);
      }
    }

    return report;
  }

  /**
   * 比较单个文本图层
   * @param {Object} original - 原始文本图层
   * @param {Object} converted - 转换后的文本图层
   * @param {number} index - 图层索引
   * @returns {Object} 比较结果
   */
  compareTextLayer(original, converted, index) {
    const comparison = {
      layerIndex: index,
      hasDifferences: false,
      differences: [],
      details: {}
    };

    if (!original && !converted) {
      return comparison;
    }

    if (!original) {
      comparison.hasDifferences = true;
      comparison.differences.push('Missing in original');
      return comparison;
    }

    if (!converted) {
      comparison.hasDifferences = true;
      comparison.differences.push('Missing in converted');
      return comparison;
    }

    // 比较关键属性
    const keyProperties = [
      'content', 'fontSize', 'fontFamily', 'fontWeight', 
      'fontStyle', 'color', 'textAlign', 'width', 'height',
      'left', 'top', 'opacity', 'visible'
    ];

    for (const prop of keyProperties) {
      const originalValue = original[prop];
      const convertedValue = converted[prop];
      
      comparison.details[prop] = {
        original: originalValue,
        converted: convertedValue,
        matches: this.valuesMatch(originalValue, convertedValue, prop)
      };

      if (!comparison.details[prop].matches) {
        comparison.hasDifferences = true;
        comparison.differences.push(`${prop}: ${originalValue} → ${convertedValue}`);
      }
    }

    return comparison;
  }

  /**
   * 检查两个值是否匹配（考虑类型和精度）
   * @param {any} value1 - 第一个值
   * @param {any} value2 - 第二个值
   * @param {string} property - 属性名称
   * @returns {boolean} 是否匹配
   */
  valuesMatch(value1, value2, property) {
    if (value1 === value2) return true;
    
    // 数值类型的近似比较
    if (typeof value1 === 'number' && typeof value2 === 'number') {
      const tolerance = property === 'fontSize' ? 1 : 0.1;
      return Math.abs(value1 - value2) <= tolerance;
    }
    
    // 字符串类型的比较（忽略大小写）
    if (typeof value1 === 'string' && typeof value2 === 'string') {
      return value1.toLowerCase().trim() === value2.toLowerCase().trim();
    }
    
    return false;
  }
}
