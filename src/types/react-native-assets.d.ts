// src/types/react-native-assets.d.ts
// Resolve asset imports (PNG/JPG/SVG) so TypeScript accepts them and metro
// can bundle them as ImageSourceProps.
declare module '*.png' {
  import { ImageSourcePropType } from 'react-native';
  const value: ImageSourcePropType;
  export default value;
}

declare module '*.jpg' {
  import { ImageSourcePropType } from 'react-native';
  const value: ImageSourcePropType;
  export default value;
}

declare module '*.jpeg' {
  import { ImageSourcePropType } from 'react-native';
  const value: ImageSourcePropType;
  export default value;
}

declare module '*.gif' {
  import { ImageSourcePropType } from 'react-native';
  const value: ImageSourcePropType;
  export default value;
}

declare module '*.svg' {
  import { SvgProps } from 'react-native-svg';
  const value: React.FC<SvgProps>;
  export default value;
}
