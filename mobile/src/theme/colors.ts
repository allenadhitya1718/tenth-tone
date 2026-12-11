// Light mirrors :root in web/css/app.css (FLYP blue). Dark is black, to
// match the Night Owl logo. brand is the owl's yellow, used sparingly (the +
// button, active tab on black, story rings, the Home tab underline); it is
// never text on white, where it fails contrast. onBrand is the logo's ink.
export const light = {
  bg: '#FFFFFF',
  bg2: '#F5F5F7',
  bg3: '#ECECEF',
  text: '#111111',
  muted: '#8A8A8A',
  muted2: '#B8B8BC',
  border: '#ECECEC',
  primary: '#1E56D6',
  // Text/border tone of the brand blue; never a fill behind white text.
  primary2: '#4C81E8',
  primaryPressed: '#1745AE',
  primarySoft: '#EAF1FD',
  onPrimary: '#FFFFFF',
  accent: '#3D7BFF',
  pink: '#E8478A',
  danger: '#EF4444',
  dangerSoft: '#FDECEC',
  warn: '#F59E0B',
  success: '#16A34A',
  // Read ticks sit on the brand-blue bubble in both themes.
  tickRead: '#9EE7FF',
  tabBar: '#FFFFFF',
  overlay: 'rgba(0,0,0,0.45)',
  brand: '#F5B700',
  onBrand: '#0B1530',
};

export type Colors = typeof light;

export const dark: Colors = {
  // Black, to match the Night Owl logo (client choice, Dec 2026), replacing
  // the navy. Cards lift just off it with the logo's ink (#0B1530) tint.
  bg: '#000000',
  bg2: '#0E121C',
  bg3: '#171C28',
  text: '#F2F4F8',
  muted: '#9CA3B4',
  muted2: '#5B6274',
  border: '#1F2432',
  primary: '#1E56D6',
  // Blue text on a dark card needs the lighter tone to clear 4.5:1, the same
  // swap the web app makes in body.dark.
  primary2: '#5B9BF5',
  primaryPressed: '#1745AE',
  primarySoft: '#111A30',
  onPrimary: '#FFFFFF',
  accent: '#3D7BFF',
  pink: '#FF6FA3',
  danger: '#F87171',
  dangerSoft: '#3A1426',
  warn: '#FBBF24',
  success: '#22C55E',
  tickRead: '#9EE7FF',
  tabBar: '#000000',
  overlay: 'rgba(0,0,0,0.65)',
  brand: '#F5B700',
  onBrand: '#0B1530',
};
