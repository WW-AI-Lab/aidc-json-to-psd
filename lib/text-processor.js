/**
 * Text layer processor for creating editable text layers in PSD files
 */

/**
 * Font mapping for common fonts to ensure Photoshop compatibility
 */
const FONT_MAPPING = {
  'Arial': 'ArialMT',
  'Arial-Bold': 'Arial-BoldMT',
  'Arial-Italic': 'Arial-ItalicMT',
  'Arial-BoldItalic': 'Arial-BoldItalicMT',
  'Helvetica': 'Helvetica',
  'Helvetica-Bold': 'Helvetica-Bold',
  'Times': 'TimesNewRomanPSMT',
  'Times-Bold': 'TimesNewRomanPS-BoldMT',
  'Times-Italic': 'TimesNewRomanPS-ItalicMT',
  'Times-BoldItalic': 'TimesNewRomanPS-BoldItalicMT',
  'Courier': 'CourierNewPSMT',
  'Courier-Bold': 'CourierNewPS-BoldMT',
  'Georgia': 'Georgia',
  'Verdana': 'Verdana',
  'AlibabaSans-Regular': 'ArialMT', // Fallback for Chinese font
  'PingFang SC': 'PingFangSC-Regular',
  'Microsoft YaHei': 'MicrosoftYaHei',
  'SimHei': 'SimHei',
  'SimSun': 'SimSun'
};

/**
 * Text alignment mapping
 */
const TEXT_ALIGN_MAPPING = {
  'left': 0,
  'center': 1,
  'right': 2,
  'justify': 3
};

/**
 * Font style mapping
 */
const FONT_STYLE_MAPPING = {
  'normal': 'normal',
  'italic': 'italic',
  'oblique': 'italic'
};

/**
 * Font weight mapping
 */
const FONT_WEIGHT_MAPPING = {
  'normal': 400,
  'bold': 700,
  '100': 100,
  '200': 200,
  '300': 300,
  '400': 400,
  '500': 500,
  '600': 600,
  '700': 700,
  '800': 800,
  '900': 900
};

/**
 * Create editable text layer for PSD
 * @param {Object} layer - Text layer data from JSON
 * @param {Object} [frame] - 预先计算好的图层边界信息（left/top/right/bottom）
 * @returns {Object} PSD text层结构（可直接赋值给ag-psd的text字段）
 */
export function createTextLayer(layer, frame = {}) {
  try {
    const textContent = layer.content || layer.text || '';
    
    if (!textContent) {
      throw new Error('Text content is required');
    }

    // Parse text properties
    const fontSize = parseFloat(layer.fontSize) || parseFloat(layer.originalFontSize) || 16;
    const fontFamily = layer.fontFamily || 'Arial';
    const fontWeight = layer.fontWeight || 'normal';
    const fontStyle = layer.fontStyle || 'normal';
    const textAlign = layer.textAlign || 'left';
    const color = parseColor(layer.color);
    const opacity = (layer.opacity !== undefined) ? layer.opacity : 1;

    // Get font name for Photoshop
    const fontInfo = layer.psFontName
      ? { psFontName: layer.psFontName, fallbackApplied: false }
      : resolveFontMapping(fontFamily, fontWeight, fontStyle);
    const psFontName = fontInfo.psFontName;

    const normalizedColor = {
      r: color.r / 255,
      g: color.g / 255,
      b: color.b / 255,
      a: Math.max(0, Math.min(1, color.a * opacity))
    };

    // Create text layer structure compatible with ag-psd
    // Use correct field names: style/styleRuns and paragraphStyle/paragraphStyleRuns
    const textLayer = {
      text: textContent,
      transform: createTextTransform(layer, frame),
      // 重要：ag-psd 需要这些边界框字段来正确设置文本区域
      left: frame.left || 0,
      top: frame.top || 0,
      right: frame.right || (frame.left || 0) + (layer.width || 100),
      bottom: frame.bottom || (frame.top || 0) + (layer.height || 20),
      // Base style (will be applied to entire text if no styleRuns)
      style: {
        font: {
          name: psFontName,
          script: 0,
          type: 0,
          synthetic: 0
        },
        fontSize: fontSize,
        fillColor: normalizedColor,
        tracking: 0, // Letter spacing
        leading: Math.round(fontSize * 1.2), // Line height
        baselineShift: 0,
        autoKerning: true,
        kerning: 0,
        strikethrough: layer.textDecoration === 'line-through',
        underline: layer.textDecoration === 'underline'
      },
      // Base paragraph style
      paragraphStyle: {
        justification: textAlign,  // Use string, ag-psd will convert
        firstLineIndent: 0,
        startIndent: 0,
        endIndent: 0,
        spaceBefore: 0,
        spaceAfter: 0
      }
    };

    return textLayer;
  } catch (error) {
    throw new Error(`Failed to create text layer: ${error.message}`);
  }
}

/**
 * Parse color string to RGBA object
 * @param {string} colorStr - Color string (hex, rgb, rgba)
 * @returns {Object} RGBA color object
 */
function parseColor(colorStr) {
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
 * Get Photoshop-compatible font name
 * @param {string} fontFamily - Font family name
 * @param {string} fontWeight - Font weight
 * @param {string} fontStyle - Font style
 * @returns {string} Photoshop font name
 */
function getPsFontName(fontFamily, fontWeight, fontStyle) {
  return resolveFontMapping(fontFamily, fontWeight, fontStyle).psFontName;
}

/**
 * Get font style flags for Photoshop
 * @param {string} fontWeight - Font weight
 * @param {string} fontStyle - Font style
 * @returns {number} Style flags
 */
function getFontStyleFlags(fontWeight, fontStyle) {
  let flags = 0;
  
  // Bold flag
  if (fontWeight === 'bold' || parseInt(fontWeight) >= 700) {
    flags |= 1; // Bold flag
  }
  
  // Italic flag
  if (fontStyle === 'italic' || fontStyle === 'oblique') {
    flags |= 2; // Italic flag
  }
  
  return flags;
}

/**
 * Create text transform matrix
 * @param {Object} layer - Layer data
 * @param {Object} frame - 图层位置框（包含left/top）
 * @returns {Array<number>} Transform matrix array
 */
function createTextTransform(layer, frame = {}) {
  const scaleX = layer.scaleX || 1;
  const scaleY = layer.scaleY || 1;
  const rotate = (layer.rotate || 0) * Math.PI / 180;
  const flipX = layer.flipX ? -1 : 1;
  const flipY = layer.flipY ? -1 : 1;

  const cos = Math.cos(rotate);
  const sin = Math.sin(rotate);

  const tx = frame.left !== undefined ? frame.left : (layer.left || 0);
  const ty = frame.top !== undefined ? frame.top : (layer.top || 0);

  return [
    cos * scaleX * flipX,
    -sin * scaleX * flipX,
    sin * scaleY * flipY,
    cos * scaleY * flipY,
    tx,
    ty
  ];
}

export function resolveFontMapping(fontFamily, fontWeight = 'normal', fontStyle = 'normal') {
  const cleanFontFamily = (fontFamily || 'Arial').replace(/['"]/g, '').trim() || 'Arial';
  const isBold = fontWeight === 'bold' || parseInt(fontWeight, 10) >= 700;
  const isItalic = fontStyle === 'italic' || fontStyle === 'oblique';

  const response = {
    requestedFamily: cleanFontFamily,
    requestedWeight: fontWeight,
    requestedStyle: fontStyle,
    matchedVariant: null,
    psFontName: '',
    fallbackApplied: false,
    fallbackTarget: null,
    message: ''
  };

  const tryResolve = (variantName) => {
    if (variantName && FONT_MAPPING[variantName]) {
      response.matchedVariant = variantName;
      response.psFontName = FONT_MAPPING[variantName];
      response.fallbackTarget = FONT_MAPPING[variantName];
      return true;
    }
    return false;
  };

  if (tryResolve(cleanFontFamily)) {
    return response;
  }

  if (isBold && isItalic && tryResolve(`${cleanFontFamily}-BoldItalic`)) {
    return response;
  }

  if (isBold && tryResolve(`${cleanFontFamily}-Bold`)) {
    return response;
  }

  if (isItalic && tryResolve(`${cleanFontFamily}-Italic`)) {
    return response;
  }

  const compactName = cleanFontFamily.replace(/\s+/g, '');
  if (compactName !== cleanFontFamily && tryResolve(compactName)) {
    return response;
  }

  response.fallbackApplied = true;
  response.psFontName = FONT_MAPPING['Arial'] || 'ArialMT';
  response.fallbackTarget = response.psFontName;
  response.message = `字体 "${cleanFontFamily}" 未在映射表中，已回退至 ${response.psFontName}。`;

  return response;
}

/**
 * Create engine data for advanced text properties
 * @param {string} text - Text content
 * @param {Object} options - Text options
 * @returns {Object} Engine data object
 */
function createEngineData(text, options) {
  // Build FontSet array - ag-psd requires Font field to be an index into this array
  // Index 0 is reserved for Adobe's invisible font
  const fonts = [
    { name: 'AdobeInvisFont', script: 0, type: 0, synthetic: 0 },
    { name: options.fontFamily, script: 0, type: 0, synthetic: 0 }
  ];
  
  // Font index for the actual text font (index 1 in FontSet)
  const fontIndex = 1;
  
  // Build complete ResourceDict and DocumentResources as per PSD specification
  const resourceDict = {
    KinsokuSet: [
      {
        Name: 'PhotoshopKinsokuHard',
        NoStart: '\u3001\u3002\uFF0C\uFF0E\u30FB\uFF1A\uFF1B\uFF1F\uFF01\u30FC\u2015\u2018\u2019\u201D\uFF09\u3015\uFF3D\uFF5D\u3009\u300B\u300D\u300F\u3011\u30FD\u30FE\u309D\u309E\u3005\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308E\u30A1\u30A3\u30A5\u30A7\u30A9\u30C3\u30E3\u30E5\u30E7\u30EE\u30F5\u30F6\u309B\u309C?!)]},.:;\u2103\u2109\u00A2\uFF05\u2030',
        NoEnd: '\u2018\u2019\u201C\uFF08\u3014\uFF3B\uFF5B\u3008\u300A\u300C\u300E\u3010([{\uFFE5\uFF04\u00A3\uFF20\u00A7\u3012\uFF03',
        Keep: '\u2015\u2025',
        Hanging: '\u3001\u3002.,'
      },
      {
        Name: 'PhotoshopKinsokuSoft',
        NoStart: '\u3001\u3002\uFF0C\uFF0E\u30FB\uFF1A\uFF1B\uFF1F\uFF01\u2018\u2019\u201D\uFF09\u3015\uFF3D\uFF5D\u3009\u300B\u300D\u300F\u3011\u30FD\u30FE\u309D\u309E\u3005',
        NoEnd: '\u2018\u2019\u201C\uFF08\u3014\uFF3B\uFF5B\u3008\u300A\u300C\u300E\u3010',
        Keep: '\u2015\u2025',
        Hanging: '\u3001\u3002.,'
      }
    ],
    MojiKumiSet: [
      { InternalName: 'Photoshop6MojiKumiSet1' },
      { InternalName: 'Photoshop6MojiKumiSet2' },
      { InternalName: 'Photoshop6MojiKumiSet3' },
      { InternalName: 'Photoshop6MojiKumiSet4' }
    ],
    TheNormalStyleSheet: 0,
    TheNormalParagraphSheet: 0,
    ParagraphSheetSet: [{
      Name: 'Normal RGB',
      DefaultStyleSheet: 0,
      Properties: {
        Justification: TEXT_ALIGN_MAPPING[options.alignment] || 0,
        FirstLineIndent: 0,
        StartIndent: 0,
        EndIndent: 0,
        SpaceBefore: 0,
        SpaceAfter: 0,
        AutoHyphenate: true,
        HyphenatedWordSize: 6,
        PreHyphen: 2,
        PostHyphen: 2,
        ConsecutiveHyphens: 8,
        Zone: 36,
        WordSpacing: [0.8, 1, 1.33],
        LetterSpacing: [0, 0, 0],
        GlyphSpacing: [1, 1, 1],
        AutoLeading: 1.2,
        LeadingType: 0,
        Hanging: false,
        Burasagari: false,
        KinsokuOrder: 0,
        EveryLineComposer: false
      }
    }],
    StyleSheetSet: [{
      Name: 'Normal RGB',
      StyleSheetData: {
        Font: fontIndex,
        FontSize: options.fontSize,
        FauxBold: false,
        FauxItalic: false,
        AutoLeading: true,
        Leading: 0,
        HorizontalScale: 1,
        VerticalScale: 1,
        Tracking: 0,
        AutoKerning: true,
        Kerning: 0,
        BaselineShift: 0,
        FontCaps: 0,
        FontBaseline: 0,
        Underline: false,
        Strikethrough: false,
        Ligatures: true,
        DLigatures: false,
        BaselineDirection: 2,
        Tsume: 0,
        StyleRunAlignment: 2,
        Language: 0,
        NoBreak: false,
        FillColor: {
          Type: 1,
          Values: [
            options.color.a,
            options.color.r / 255,
            options.color.g / 255,
            options.color.b / 255
          ]
        },
        StrokeColor: {
          Type: 1,
          Values: [1, 0, 0, 0]
        },
        FillFlag: true,
        StrokeFlag: false,
        FillFirst: true,
        YUnderline: 1,
        OutlineWidth: 1,
        CharacterDirection: 0,
        HindiNumbers: false,
        Kashida: 1,
        DiacriticPos: 2
      }
    }],
    FontSet: fonts.map(f => ({
      Name: f.name,
      Script: f.script,
      FontType: f.type,
      Synthetic: f.synthetic
    })),
    SuperscriptSize: 0.583,
    SuperscriptPosition: 0.333,
    SubscriptSize: 0.583,
    SubscriptPosition: 0.333,
    SmallCapSize: 0.7
  };
  
  return {
    EngineDict: {
      Editor: {
        Text: text
      },
      ParagraphRun: {
        DefaultRunData: {
          ParagraphSheet: {
            DefaultStyleSheet: 0,
            Properties: {}
          },
          Adjustments: {
            Axis: [1, 0, 1],
            XY: [0, 0]
          }
        },
        RunArray: [{
          ParagraphSheet: {
            DefaultStyleSheet: 0,
            Properties: {
              Justification: TEXT_ALIGN_MAPPING[options.alignment] || 0
            }
          },
          Adjustments: {
            Axis: [1, 0, 1],
            XY: [0, 0]
          }
        }],
        RunLengthArray: [text.length],
        IsJoinable: 1
      },
      StyleRun: {
        DefaultRunData: {
          StyleSheet: {
            StyleSheetData: {
              Font: fontIndex,  // ✓ Use font index, not string
              FontSize: options.fontSize,
              AutoKerning: true,
              Kerning: 0,
              FillColor: {
                Type: 1,
                Values: [
                  options.color.a,
                  options.color.r / 255,
                  options.color.g / 255,
                  options.color.b / 255
                ]
              }
            }
          }
        },
        RunArray: [{
          StyleSheet: {
            StyleSheetData: {
              Font: fontIndex,  // ✓ Use font index, not string
              FontSize: options.fontSize,
              AutoKerning: true,
              Kerning: 0,
              FillColor: {
                Type: 1,
                Values: [
                  options.color.a,
                  options.color.r / 255,
                  options.color.g / 255,
                  options.color.b / 255
                ]
              }
            }
          }
        }],
        RunLengthArray: [text.length],
        IsJoinable: 2
      },
      GridInfo: {
        GridIsOn: false,
        ShowGrid: false,
        GridSize: 18,
        GridLeading: 22,
        GridColor: { Type: 1, Values: [1, 0, 0, 1] },
        GridLeadingFillColor: { Type: 1, Values: [1, 0, 0, 1] },
        AlignLineHeightToGridFlags: false
      },
      AntiAlias: 4,  // 'sharp'
      UseFractionalGlyphWidths: true,
      Rendered: {
        Version: 1,
        Shapes: {
          WritingDirection: 0,
          Children: [{
            ShapeType: 0,
            Procession: 0,
            Lines: {
              WritingDirection: 0,
              Children: []
            },
            Cookie: {
              Photoshop: {
                ShapeType: 0,
                PointBase: [0, 0],
                Base: {
                  ShapeType: 0,
                  TransformPoint0: [1, 0],
                  TransformPoint1: [0, 1],
                  TransformPoint2: [0, 0]
                }
              }
            }
          }]
        }
      }
    },
    ResourceDict: resourceDict,
    DocumentResources: resourceDict  // Same as ResourceDict for consistency
  };
}

/**
 * Validate text layer data
 * @param {Object} layer - Text layer data
 * @returns {boolean} True if valid
 */
export function validateTextLayer(layer) {
  if (!layer) return false;
  if (!layer.content && !layer.text) return false;
  if (layer.type !== 'text') return false;
  
  return true;
}

/**
 * Get text metrics for layout calculations
 * @param {Object} layer - Text layer data
 * @returns {Object} Text metrics
 */
export function getTextMetrics(layer) {
  const fontSize = parseFloat(layer.fontSize) || parseFloat(layer.originalFontSize) || 16;
  const textContent = layer.content || layer.text || '';
  
  // Rough estimation of text dimensions
  const avgCharWidth = fontSize * 0.6; // Approximate character width
  const lineHeight = fontSize * 1.2; // Standard line height
  
  const lines = textContent.split('\n');
  const maxLineLength = Math.max(...lines.map(line => line.length));
  
  return {
    width: maxLineLength * avgCharWidth,
    height: lines.length * lineHeight,
    lineCount: lines.length,
    fontSize: fontSize,
    estimatedWidth: layer.width || maxLineLength * avgCharWidth,
    estimatedHeight: layer.height || lines.length * lineHeight
  };
}

export default {
  createTextLayer,
  validateTextLayer,
  getTextMetrics,
  parseColor,
  getPsFontName,
  resolveFontMapping
};
