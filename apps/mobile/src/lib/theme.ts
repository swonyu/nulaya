export type ThemeMode = 'system' | 'light' | 'dark';
export type Theme = {
  background: string;
  surface: string;
  inset: string;
  text: string;
  muted: string;
  border: string;
  brand: string;
  onBrand: string;
  tint: string;
  positive: string;
  warning: string;
  warningBg: string;
  danger: string;
  hero: string;
  dark: boolean;
};
export const light: Theme = {
  background: '#F7F3ED',
  surface: '#FFFCF7',
  inset: '#EEE5D8',
  text: '#2F2923',
  muted: '#6B5F52',
  border: '#D9CDBE',
  brand: '#795039',
  onBrand: '#FFFDF8',
  tint: '#EADCC9',
  positive: '#35624B',
  warning: '#7C521D',
  warningBg: '#FFF0D8',
  danger: '#A13732',
  hero: '#E5D2B7',
  dark: false,
};
// Approved screenshot palette: preserve these colours when polishing the app.
export const dark: Theme = {
  background: '#1E111A',
  surface: '#2C1B27',
  inset: '#392532',
  text: '#FFF4F8',
  muted: '#D0B1C1',
  border: '#634053',
  brand: '#F1AECC',
  onBrand: '#3F172A',
  tint: '#472A3C',
  positive: '#A7D5BA',
  warning: '#F6D29B',
  warningBg: '#3F2D22',
  danger: '#FFADB9',
  hero: '#4A293B',
  dark: true,
};
