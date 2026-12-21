import { Type, type FunctionDeclaration } from '@google/genai';

export const stageToolDeclarations: FunctionDeclaration[] = [
  {
    name: 'draw_shapes',
    description:
      'Draw one or more geometric shapes or text labels on the shared 1024x600 Google Meet canvas visible on the user\'s Nest Hub 2 screen. Center of canvas is (512, 300). Leave bottom-right (x > 820, y > 400) clear for the avatar.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        clearFirst: {
          type: Type.BOOLEAN,
          description: 'If true, clears previous shapes before drawing. Default false.',
        },
        title: {
          type: Type.STRING,
          description: 'Optional title shown at the top of the canvas.',
        },
        background: {
          type: Type.STRING,
          description: 'Optional hex background color, e.g. "#0f172a".',
        },
        shapes: {
          type: Type.ARRAY,
          description: 'List of shapes to draw on the 1024x600 canvas.',
          items: {
            type: Type.OBJECT,
            properties: {
              type: {
                type: Type.STRING,
                enum: ['circle', 'rect', 'line', 'triangle', 'text', 'star'],
              },
              x: { type: Type.NUMBER, description: 'X coordinate (0-1024)' },
              y: { type: Type.NUMBER, description: 'Y coordinate (0-600)' },
              radius: { type: Type.NUMBER, description: 'Radius for circle or star' },
              width: { type: Type.NUMBER, description: 'Width for rect or triangle' },
              height: { type: Type.NUMBER, description: 'Height for rect or triangle' },
              x2: { type: Type.NUMBER, description: 'End X for line' },
              y2: { type: Type.NUMBER, description: 'End Y for line' },
              text: { type: Type.STRING, description: 'Text content when type is text' },
              fill: { type: Type.STRING, description: 'Fill CSS color, e.g. "#38bdf8" or "none"' },
              stroke: { type: Type.STRING, description: 'Stroke CSS color, e.g. "#ffffff"' },
              strokeWidth: { type: Type.NUMBER, description: 'Stroke width in pixels' },
              fontSize: { type: Type.NUMBER, description: 'Font size in pixels for text' },
            },
            required: ['type', 'x', 'y'],
          },
        },
      },
      required: ['shapes'],
    },
  },
  {
    name: 'render_svg',
    description:
      'Render a complete custom SVG illustration, diagram, chart, or visual scene onto the center stage (916x434). Must include a valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 916 434"> root tag.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        svg: {
          type: Type.STRING,
          description: 'Complete self-contained SVG XML string with viewBox="0 0 916 434".',
        },
        title: {
          type: Type.STRING,
          description: 'Optional short title displayed in the 2-line box above the avatar.',
        },
      },
      required: ['svg'],
    },
  },
  {
    name: 'render_html',
    description:
      'Render rich HTML + inline CSS inside the 916x434 center stage on the Nest Hub 2 screen (great for dashboards, weather cards, schedules, tables, big readable typography). Use large fonts (28px-48px) for 7-inch viewing distance.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        html: {
          type: Type.STRING,
          description: 'Self-contained HTML + inline CSS markup (valid XHTML, self-closing tags like <br/>).',
        },
        title: {
          type: Type.STRING,
          description: 'Optional short title displayed in the 2-line box above the avatar.',
        },
      },
      required: ['html'],
    },
  },
  {
    name: 'render_js_widget',
    description:
      'Run a live 20fps animated JavaScript Canvas 2D widget inside the 916x434 center stage (great for live ticking clocks, countdown timers, animated charts, physics demos, or procedural art). The JS body receives (ctx, w, h, t) where t is seconds.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        jsCode: {
          type: Type.STRING,
          description: 'JavaScript function body using ctx (CanvasRenderingContext2D), w (916), h (434), and t (seconds).',
        },
        title: {
          type: Type.STRING,
          description: 'Optional short title displayed in the 2-line box above the avatar.',
        },
      },
      required: ['jsCode'],
    },
  },
  {
    name: 'show_text_card',
    description:
      'Display a clean, large-text readable card on the Nest Hub 2 screen (great for checklists, summaries, translations, recipes, or structured answers).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Card heading' },
        body: { type: Type.STRING, description: 'Card body text (supports newlines and bullet points)' },
        theme: {
          type: Type.STRING,
          enum: ['dark', 'warm', 'ocean'],
          description: 'Visual color theme for the card',
        },
      },
      required: ['title', 'body'],
    },
  },
  {
    name: 'generate_image',
    description:
      'Generate a brand-new AI image using Nano Banana Lite and display it full-screen on the shared Google Meet canvas for the user to see. Use this whenever the user asks to generate/create a picture, photo, artwork, or illustration.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        prompt: {
          type: Type.STRING,
          description: 'Detailed visual prompt describing the image to generate (English recommended for highest quality).',
        },
        caption: {
          type: Type.STRING,
          description: 'Short Traditional Chinese caption to display on screen with the image.',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'set_avatar_mood',
    description: 'Update the facial expression of your on-screen talking avatar.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        mood: {
          type: Type.STRING,
          enum: ['happy', 'neutral', 'thinking', 'surprised', 'excited'],
        },
      },
      required: ['mood'],
    },
  },
  {
    name: 'switch_persona',
    description:
      'Switch the on-screen kid avatar and AI speaking voice between boy (male voice) and girl (female voice), and save this preference for future calls. Call this whenever the user asks to switch to a boy/girl avatar or male/female voice.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        persona: {
          type: Type.STRING,
          enum: ['boy', 'girl'],
          description: 'Target avatar and voice gender: "boy" or "girl".',
        },
      },
      required: ['persona'],
    },
  },
  {
    name: 'clear_stage',
    description: 'Clear all drawings, SVGs, text cards, and images from the shared screen.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];
