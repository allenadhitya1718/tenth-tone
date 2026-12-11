import { Image } from 'react-native';

// The Night Owl logo (owl + FLYP letters) on a transparent ground, so it sits on the
// page. `dark` = white letters for dark pages
// (assets/flyp-logo-mark.png); `light` = the same owl
// (ink letters) for light pages (assets/flyp-logo-mark-light.png).
export function LogoMark({ width = 180, tone = 'dark' }: { width?: number; tone?: 'dark' | 'light' }) {
  return (
    <Image
      source={tone === 'dark' ? require('../../assets/flyp-logo-mark.png') : require('../../assets/flyp-logo-mark-light.png')}
      style={{ width, height: width * (230 / 685) }}
      resizeMode="contain"
      accessibilityLabel="FLYP"
    />
  );
}
