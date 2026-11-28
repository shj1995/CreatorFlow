import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Text"',
          '"SF Pro Display"',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei"',
          'system-ui',
          'sans-serif',
        ],
        mono: [
          '"SF Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
      colors: {
        canvas: 'rgb(var(--bg-canvas-rgb) / <alpha-value>)',
        sidebar: 'rgb(var(--bg-sidebar-rgb) / <alpha-value>)',
        surface: 'rgb(var(--bg-surface-rgb) / <alpha-value>)',
        elevated: 'rgb(var(--bg-elevated-rgb) / <alpha-value>)',
        subtle: 'rgb(var(--bg-subtle-rgb) / <alpha-value>)',
        line: 'var(--border-line)',
        'line-strong': 'var(--border-strong)',
        ink: 'rgb(var(--text-primary-rgb) / <alpha-value>)',
        'ink-secondary': 'rgb(var(--text-secondary-rgb) / <alpha-value>)',
        'ink-muted': 'rgb(var(--text-muted-rgb) / <alpha-value>)',
        accent: {
          DEFAULT: 'rgb(var(--accent-rgb) / <alpha-value>)',
          hover: 'rgb(var(--accent-hover-rgb) / <alpha-value>)',
          soft: 'var(--accent-soft)',
        },
        platform: {
          bilibili: '#FB7299',
          douyin: '#FE2C55',
          xiaohongshu: '#FF2442',
          channels: '#FA9D3B',
          kuaishou: '#FF4906',
        },
      },
      boxShadow: {
        card: '0 1px 2px rgba(0, 0, 0, 0.04), 0 0 0 1px var(--border-line)',
        popover: '0 12px 32px -4px rgba(0, 0, 0, 0.16), 0 0 0 1px var(--border-line)',
        'glow-accent': '0 0 0 3px var(--accent-soft)',
      },
      borderRadius: {
        xl: '0.75rem',
        '2xl': '1rem',
      },
    },
  },
  plugins: [],
};

export default config;
