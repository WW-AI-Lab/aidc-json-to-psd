import { PsdReader } from './psd-reader.js';
import fs from 'fs/promises';
import path from 'path';

/**
 * 图层对比工具，专门用于比较转换前后的文本图层差异
 */
export class LayerComparisonTool {
  constructor(options = {}) {
    this.options = {
      tolerance: {
        fontSize: 2,        // 字体大小容差
        position: 5,        // 位置容差（像素）
        opacity: 0.05,      // 透明度容差
        ...options.tolerance
      },
      ignoreProperties: options.ignoreProperties || [], // 忽略的属性
      ...options
    };
    
    this.psdReader = new PsdReader({
      extractTextDetails: true,
      extractImages: false
    });
  }

  /**
   * 完整的转换对比流程
   * @param {string} originalJsonPath - 原始JSON文件路径
   * @param {string} psdPath - 转换后的PSD文件路径
   * @returns {Promise<Object>} 详细的对比报告
   */
  async compareConversionAccuracy(originalJsonPath, psdPath) {
    try {
      console.log('🔍 开始转换准确性对比...');
      
      // 1. 读取原始JSON数据
      console.log('📖 读取原始JSON数据...');
      const originalJsonContent = await fs.readFile(originalJsonPath, 'utf-8');
      const originalJson = JSON.parse(originalJsonContent);
      
      // 2. 从PSD提取数据
      console.log('🔍 从PSD文件提取数据...');
      const psdResult = await this.psdReader.convertPsdToJson(psdPath);
      
      if (!psdResult.success) {
        throw new Error(`PSD读取失败: ${psdResult.message}`);
      }
      
      // 3. 执行详细对比
      console.log('⚖️  执行详细对比分析...');
      const comparisonReport = this.performDetailedComparison(originalJson, psdResult.data);
      
      // 4. 生成可视化报告
      const visualReport = this.generateVisualReport(comparisonReport);
      
      console.log('✅ 对比分析完成!');
      
      return {
        success: true,
        originalFile: path.basename(originalJsonPath),
        psdFile: path.basename(psdPath),
        comparison: comparisonReport,
        visualReport: visualReport,
        timestamp: new Date().toISOString()
      };
      
    } catch (error) {
      return {
        success: false,
        error: error.message,
        timestamp: new Date().toISOString()
      };
    }
  }

  /**
   * 执行详细的图层对比分析
   * @param {Object} originalJson - 原始JSON数据
   * @param {Object} extractedJson - 从PSD提取的JSON数据
   * @returns {Object} 详细对比报告
   */
  performDetailedComparison(originalJson, extractedJson) {
    const report = {
      summary: {
        originalLayers: originalJson.layers.length,
        extractedLayers: extractedJson.layers.length,
        textLayersOriginal: 0,
        textLayersExtracted: 0,
        matchedLayers: 0,
        unmatchedLayers: 0,
        accuracyScore: 0
      },
      canvasComparison: this.compareCanvasProperties(originalJson, extractedJson),
      layerComparisons: [],
      textLayerAnalysis: {
        perfectMatches: 0,
        nearMatches: 0,
        significantDifferences: 0,
        missingLayers: 0,
        extraLayers: 0
      },
      propertyAccuracy: {}
    };

    // 过滤文本图层
    const originalTextLayers = originalJson.layers.filter(l => l.type === 'text' && l.visible !== false);
    const extractedTextLayers = extractedJson.layers.filter(l => l.type === 'text');
    
    report.summary.textLayersOriginal = originalTextLayers.length;
    report.summary.textLayersExtracted = extractedTextLayers.length;

    // 尝试匹配文本图层（基于内容和位置）
    const layerMatches = this.matchTextLayers(originalTextLayers, extractedTextLayers);
    
    // 分析每个匹配的图层对
    layerMatches.forEach((match, index) => {
      const comparison = this.compareTextLayerDetailed(match.original, match.extracted, index);
      report.layerComparisons.push(comparison);
      
      // 更新统计信息
      if (comparison.overallMatch === 'perfect') {
        report.textLayerAnalysis.perfectMatches++;
        report.summary.matchedLayers++;
      } else if (comparison.overallMatch === 'near') {
        report.textLayerAnalysis.nearMatches++;
        report.summary.matchedLayers++;
      } else {
        report.textLayerAnalysis.significantDifferences++;
        report.summary.unmatchedLayers++;
      }
    });

    // 统计未匹配的图层
    report.textLayerAnalysis.missingLayers = Math.max(0, originalTextLayers.length - layerMatches.length);
    report.textLayerAnalysis.extraLayers = Math.max(0, extractedTextLayers.length - layerMatches.length);

    // 计算属性准确性
    report.propertyAccuracy = this.calculatePropertyAccuracy(report.layerComparisons);
    
    // 计算总体准确性分数
    report.summary.accuracyScore = this.calculateAccuracyScore(report);

    return report;
  }

  /**
   * 匹配原始和提取的文本图层
   * @param {Array} originalLayers - 原始文本图层
   * @param {Array} extractedLayers - 提取的文本图层
   * @returns {Array} 匹配的图层对
   */
  matchTextLayers(originalLayers, extractedLayers) {
    const matches = [];
    const usedExtracted = new Set();

    for (const original of originalLayers) {
      let bestMatch = null;
      let bestScore = 0;

      for (let i = 0; i < extractedLayers.length; i++) {
        if (usedExtracted.has(i)) continue;
        
        const extracted = extractedLayers[i];
        const score = this.calculateLayerMatchScore(original, extracted);
        
        if (score > bestScore && score > 0.3) { // 最低匹配阈值
          bestScore = score;
          bestMatch = { original, extracted, index: i, score };
        }
      }

      if (bestMatch) {
        matches.push(bestMatch);
        usedExtracted.add(bestMatch.index);
      }
    }

    return matches;
  }

  /**
   * 计算图层匹配分数
   * @param {Object} original - 原始图层
   * @param {Object} extracted - 提取的图层
   * @returns {number} 匹配分数 (0-1)
   */
  calculateLayerMatchScore(original, extracted) {
    let score = 0;
    let factors = 0;

    // 文本内容匹配 (权重: 40%)
    if (original.content && extracted.content) {
      const contentSimilarity = this.calculateTextSimilarity(original.content, extracted.content);
      score += contentSimilarity * 0.4;
      factors += 0.4;
    }

    // 位置匹配 (权重: 30%)
    if (original.left !== undefined && extracted.left !== undefined) {
      const positionSimilarity = this.calculatePositionSimilarity(original, extracted);
      score += positionSimilarity * 0.3;
      factors += 0.3;
    }

    // 字体大小匹配 (权重: 20%)
    if (original.fontSize && extracted.fontSize) {
      const sizeSimilarity = this.calculateSizeSimilarity(original.fontSize, extracted.fontSize);
      score += sizeSimilarity * 0.2;
      factors += 0.2;
    }

    // 字体族匹配 (权重: 10%)
    if (original.fontFamily && extracted.fontFamily) {
      const fontSimilarity = this.calculateFontSimilarity(original.fontFamily, extracted.fontFamily);
      score += fontSimilarity * 0.1;
      factors += 0.1;
    }

    return factors > 0 ? score / factors : 0;
  }

  /**
   * 详细比较单个文本图层
   * @param {Object} original - 原始图层
   * @param {Object} extracted - 提取的图层
   * @param {number} index - 图层索引
   * @returns {Object} 详细比较结果
   */
  compareTextLayerDetailed(original, extracted, index) {
    const comparison = {
      layerIndex: index,
      matchScore: this.calculateLayerMatchScore(original, extracted),
      overallMatch: 'unknown',
      properties: {},
      criticalDifferences: [],
      minorDifferences: [],
      perfectMatches: []
    };

    // 定义关键属性及其重要性
    const properties = {
      content: { weight: 0.3, critical: true },
      fontSize: { weight: 0.2, critical: true },
      fontFamily: { weight: 0.15, critical: false },
      fontWeight: { weight: 0.1, critical: false },
      fontStyle: { weight: 0.05, critical: false },
      color: { weight: 0.1, critical: false },
      textAlign: { weight: 0.05, critical: false },
      left: { weight: 0.1, critical: true },
      top: { weight: 0.1, critical: true },
      width: { weight: 0.05, critical: false },
      height: { weight: 0.05, critical: false },
      opacity: { weight: 0.05, critical: false }
    };

    let totalScore = 0;
    let totalWeight = 0;
    let criticalIssues = 0;

    for (const [prop, config] of Object.entries(properties)) {
      if (this.options.ignoreProperties.includes(prop)) continue;

      const originalValue = original[prop];
      const extractedValue = extracted[prop];
      
      const propComparison = this.compareProperty(prop, originalValue, extractedValue);
      comparison.properties[prop] = propComparison;

      totalScore += propComparison.similarity * config.weight;
      totalWeight += config.weight;

      if (propComparison.matches) {
        comparison.perfectMatches.push(prop);
      } else if (config.critical) {
        comparison.criticalDifferences.push({
          property: prop,
          original: originalValue,
          extracted: extractedValue,
          difference: propComparison.difference
        });
        criticalIssues++;
      } else {
        comparison.minorDifferences.push({
          property: prop,
          original: originalValue,
          extracted: extractedValue,
          difference: propComparison.difference
        });
      }
    }

    // 确定总体匹配等级
    const overallScore = totalWeight > 0 ? totalScore / totalWeight : 0;
    
    if (overallScore >= 0.95 && criticalIssues === 0) {
      comparison.overallMatch = 'perfect';
    } else if (overallScore >= 0.8 && criticalIssues <= 1) {
      comparison.overallMatch = 'near';
    } else if (overallScore >= 0.6) {
      comparison.overallMatch = 'partial';
    } else {
      comparison.overallMatch = 'poor';
    }

    comparison.overallScore = overallScore;
    comparison.criticalIssueCount = criticalIssues;

    return comparison;
  }

  /**
   * 比较单个属性
   * @param {string} property - 属性名
   * @param {any} originalValue - 原始值
   * @param {any} extractedValue - 提取的值
   * @returns {Object} 属性比较结果
   */
  compareProperty(property, originalValue, extractedValue) {
    const result = {
      property,
      original: originalValue,
      extracted: extractedValue,
      matches: false,
      similarity: 0,
      difference: null
    };

    if (originalValue === undefined && extractedValue === undefined) {
      result.matches = true;
      result.similarity = 1;
      return result;
    }

    if (originalValue === undefined || extractedValue === undefined) {
      result.difference = 'Missing value';
      return result;
    }

    switch (property) {
      case 'content':
        result.similarity = this.calculateTextSimilarity(originalValue, extractedValue);
        result.matches = result.similarity >= 0.95;
        if (!result.matches) {
          result.difference = `Text content differs`;
        }
        break;

      case 'fontSize':
        const sizeDiff = Math.abs(originalValue - extractedValue);
        result.similarity = Math.max(0, 1 - sizeDiff / Math.max(originalValue, extractedValue));
        result.matches = sizeDiff <= this.options.tolerance.fontSize;
        if (!result.matches) {
          result.difference = `Size difference: ${sizeDiff}px`;
        }
        break;

      case 'left':
      case 'top':
      case 'width':
      case 'height':
        const posDiff = Math.abs(originalValue - extractedValue);
        result.similarity = Math.max(0, 1 - posDiff / Math.max(Math.abs(originalValue), Math.abs(extractedValue), 100));
        result.matches = posDiff <= this.options.tolerance.position;
        if (!result.matches) {
          result.difference = `Position difference: ${posDiff}px`;
        }
        break;

      case 'opacity':
        const opacityDiff = Math.abs(originalValue - extractedValue);
        result.similarity = Math.max(0, 1 - opacityDiff);
        result.matches = opacityDiff <= this.options.tolerance.opacity;
        if (!result.matches) {
          result.difference = `Opacity difference: ${opacityDiff.toFixed(3)}`;
        }
        break;

      case 'fontFamily':
        result.similarity = this.calculateFontSimilarity(originalValue, extractedValue);
        result.matches = result.similarity >= 0.8;
        if (!result.matches) {
          result.difference = `Font family differs: ${originalValue} vs ${extractedValue}`;
        }
        break;

      case 'color':
        result.similarity = this.calculateColorSimilarity(originalValue, extractedValue);
        result.matches = result.similarity >= 0.9;
        if (!result.matches) {
          result.difference = `Color differs: ${originalValue} vs ${extractedValue}`;
        }
        break;

      default:
        // 字符串比较
        if (typeof originalValue === 'string' && typeof extractedValue === 'string') {
          result.similarity = originalValue.toLowerCase() === extractedValue.toLowerCase() ? 1 : 0;
          result.matches = result.similarity === 1;
        } else {
          result.similarity = originalValue === extractedValue ? 1 : 0;
          result.matches = result.similarity === 1;
        }
        
        if (!result.matches) {
          result.difference = `Value differs: ${originalValue} vs ${extractedValue}`;
        }
        break;
    }

    return result;
  }

  /**
   * 计算文本相似度
   * @param {string} text1 - 文本1
   * @param {string} text2 - 文本2
   * @returns {number} 相似度 (0-1)
   */
  calculateTextSimilarity(text1, text2) {
    if (!text1 || !text2) return 0;
    
    const str1 = text1.toLowerCase().trim();
    const str2 = text2.toLowerCase().trim();
    
    if (str1 === str2) return 1;
    
    // 简单的编辑距离相似度
    const maxLen = Math.max(str1.length, str2.length);
    if (maxLen === 0) return 1;
    
    const distance = this.levenshteinDistance(str1, str2);
    return Math.max(0, 1 - distance / maxLen);
  }

  /**
   * 计算位置相似度
   * @param {Object} pos1 - 位置1
   * @param {Object} pos2 - 位置2
   * @returns {number} 相似度 (0-1)
   */
  calculatePositionSimilarity(pos1, pos2) {
    const leftDiff = Math.abs((pos1.left || 0) - (pos2.left || 0));
    const topDiff = Math.abs((pos1.top || 0) - (pos2.top || 0));
    
    const maxDiff = Math.max(leftDiff, topDiff);
    const tolerance = this.options.tolerance.position;
    
    return Math.max(0, 1 - maxDiff / (tolerance * 10));
  }

  /**
   * 计算字体大小相似度
   * @param {number} size1 - 字体大小1
   * @param {number} size2 - 字体大小2
   * @returns {number} 相似度 (0-1)
   */
  calculateSizeSimilarity(size1, size2) {
    const diff = Math.abs(size1 - size2);
    const tolerance = this.options.tolerance.fontSize;
    
    return Math.max(0, 1 - diff / tolerance);
  }

  /**
   * 计算字体族相似度
   * @param {string} font1 - 字体族1
   * @param {string} font2 - 字体族2
   * @returns {number} 相似度 (0-1)
   */
  calculateFontSimilarity(font1, font2) {
    if (!font1 || !font2) return 0;
    
    const f1 = font1.toLowerCase().replace(/['"]/g, '').trim();
    const f2 = font2.toLowerCase().replace(/['"]/g, '').trim();
    
    if (f1 === f2) return 1;
    
    // 检查是否为相同字体族的不同变体
    const baseName1 = f1.split(/[-\s]/)[0];
    const baseName2 = f2.split(/[-\s]/)[0];
    
    if (baseName1 === baseName2) return 0.8;
    
    return 0;
  }

  /**
   * 计算颜色相似度
   * @param {string} color1 - 颜色1
   * @param {string} color2 - 颜色2
   * @returns {number} 相似度 (0-1)
   */
  calculateColorSimilarity(color1, color2) {
    if (!color1 || !color2) return 0;
    
    // 简单的颜色字符串比较
    const c1 = color1.toLowerCase().trim();
    const c2 = color2.toLowerCase().trim();
    
    return c1 === c2 ? 1 : 0;
  }

  /**
   * 计算编辑距离
   * @param {string} str1 - 字符串1
   * @param {string} str2 - 字符串2
   * @returns {number} 编辑距离
   */
  levenshteinDistance(str1, str2) {
    const matrix = [];
    
    for (let i = 0; i <= str2.length; i++) {
      matrix[i] = [i];
    }
    
    for (let j = 0; j <= str1.length; j++) {
      matrix[0][j] = j;
    }
    
    for (let i = 1; i <= str2.length; i++) {
      for (let j = 1; j <= str1.length; j++) {
        if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1];
        } else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          );
        }
      }
    }
    
    return matrix[str2.length][str1.length];
  }

  /**
   * 比较画布属性
   * @param {Object} original - 原始JSON
   * @param {Object} extracted - 提取的JSON
   * @returns {Object} 画布比较结果
   */
  compareCanvasProperties(original, extracted) {
    return {
      width: {
        original: original.width,
        extracted: extracted.width,
        matches: original.width === extracted.width
      },
      height: {
        original: original.height,
        extracted: extracted.height,
        matches: original.height === extracted.height
      },
      backgroundColor: {
        original: original.backgroundColor,
        extracted: extracted.backgroundColor,
        matches: original.backgroundColor === extracted.backgroundColor
      }
    };
  }

  /**
   * 计算属性准确性统计
   * @param {Array} layerComparisons - 图层比较结果
   * @returns {Object} 属性准确性统计
   */
  calculatePropertyAccuracy(layerComparisons) {
    const accuracy = {};
    const propertyStats = {};

    layerComparisons.forEach(comparison => {
      Object.entries(comparison.properties).forEach(([prop, result]) => {
        if (!propertyStats[prop]) {
          propertyStats[prop] = { total: 0, matches: 0, totalSimilarity: 0 };
        }
        
        propertyStats[prop].total++;
        propertyStats[prop].totalSimilarity += result.similarity;
        
        if (result.matches) {
          propertyStats[prop].matches++;
        }
      });
    });

    Object.entries(propertyStats).forEach(([prop, stats]) => {
      accuracy[prop] = {
        matchRate: stats.total > 0 ? stats.matches / stats.total : 0,
        averageSimilarity: stats.total > 0 ? stats.totalSimilarity / stats.total : 0,
        totalComparisons: stats.total
      };
    });

    return accuracy;
  }

  /**
   * 计算总体准确性分数
   * @param {Object} report - 对比报告
   * @returns {number} 准确性分数 (0-100)
   */
  calculateAccuracyScore(report) {
    const { textLayerAnalysis, summary } = report;
    
    if (summary.textLayersOriginal === 0) return 100;
    
    const matchRate = summary.matchedLayers / summary.textLayersOriginal;
    const perfectRate = textLayerAnalysis.perfectMatches / summary.textLayersOriginal;
    const nearRate = textLayerAnalysis.nearMatches / summary.textLayersOriginal;
    
    // 加权计算分数
    const score = (perfectRate * 100) + (nearRate * 80) + ((matchRate - perfectRate - nearRate) * 60);
    
    return Math.max(0, Math.min(100, score));
  }

  /**
   * 生成可视化报告
   * @param {Object} comparisonReport - 对比报告
   * @returns {Object} 可视化报告数据
   */
  generateVisualReport(comparisonReport) {
    const { summary, textLayerAnalysis, propertyAccuracy } = comparisonReport;
    
    return {
      scoreCard: {
        overallScore: summary.accuracyScore,
        grade: this.getGrade(summary.accuracyScore),
        layerMatchRate: summary.textLayersOriginal > 0 ? 
          (summary.matchedLayers / summary.textLayersOriginal * 100) : 100
      },
      
      layerBreakdown: {
        perfect: textLayerAnalysis.perfectMatches,
        near: textLayerAnalysis.nearMatches,
        partial: textLayerAnalysis.significantDifferences,
        missing: textLayerAnalysis.missingLayers,
        extra: textLayerAnalysis.extraLayers
      },
      
      propertyScores: Object.entries(propertyAccuracy).map(([prop, stats]) => ({
        property: prop,
        matchRate: Math.round(stats.matchRate * 100),
        similarity: Math.round(stats.averageSimilarity * 100),
        comparisons: stats.totalComparisons
      })).sort((a, b) => b.similarity - a.similarity),
      
      recommendations: this.generateRecommendations(comparisonReport)
    };
  }

  /**
   * 获取分数等级
   * @param {number} score - 分数
   * @returns {string} 等级
   */
  getGrade(score) {
    if (score >= 95) return 'A+';
    if (score >= 90) return 'A';
    if (score >= 85) return 'B+';
    if (score >= 80) return 'B';
    if (score >= 75) return 'C+';
    if (score >= 70) return 'C';
    if (score >= 60) return 'D';
    return 'F';
  }

  /**
   * 生成改进建议
   * @param {Object} comparisonReport - 对比报告
   * @returns {Array} 建议列表
   */
  generateRecommendations(comparisonReport) {
    const recommendations = [];
    const { propertyAccuracy, textLayerAnalysis } = comparisonReport;
    
    // 基于属性准确性的建议
    Object.entries(propertyAccuracy).forEach(([prop, stats]) => {
      if (stats.matchRate < 0.8) {
        switch (prop) {
          case 'fontSize':
            recommendations.push('考虑调整字体大小的DPI缩放比例');
            break;
          case 'fontFamily':
            recommendations.push('检查字体映射表，确保Photoshop字体正确转换为Web字体');
            break;
          case 'left':
          case 'top':
            recommendations.push('检查坐标系统转换，可能存在中心点与左上角的转换问题');
            break;
          case 'color':
            recommendations.push('验证颜色格式转换，确保RGB/RGBA值正确解析');
            break;
        }
      }
    });
    
    // 基于图层分析的建议
    if (textLayerAnalysis.missingLayers > 0) {
      recommendations.push(`有${textLayerAnalysis.missingLayers}个文本图层未能从PSD中提取，检查图层可见性和文本内容`);
    }
    
    if (textLayerAnalysis.extraLayers > 0) {
      recommendations.push(`PSD中发现${textLayerAnalysis.extraLayers}个额外的文本图层，可能是转换过程中产生的`);
    }
    
    return recommendations;
  }
}
