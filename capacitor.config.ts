import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.andiarman.sketch',
  appName: 'Sketch',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    backgroundColor: '#1c1f26'
  }
};

export default config;
