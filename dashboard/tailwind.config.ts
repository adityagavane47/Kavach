import type { Config } from 'tailwindcss';

export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        fog: '#E8EDF1',
        ink: '#10222F',
        steel: '#5C6E7B',
        brass: '#A8772A',
        settled: '#2E6F62',
        oxblood: '#8A2E37',
      },
      fontFamily: { sans: ['var(--font-archivo)', 'system-ui', 'sans-serif'] },
      // Type scale 1.25: 17 / 21 / 27 / 33 / 42 / 66 / 104
      fontSize: {
        t17: ['17px', '1.55'],
        t21: ['21px', '1.4'],
        t27: ['27px', '1.3'],
        t33: ['33px', '1.2'],
        t42: ['42px', '1.15'],
        t66: ['66px', '1.05'],
        t104: ['104px', '1'],
      },
      borderRadius: { ctl: '4px' },
    },
  },
  plugins: [],
} satisfies Config;
