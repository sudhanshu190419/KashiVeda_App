/**
 * @format
 */

import './src/features/livekit/polyfills.ts';
import { fcmService } from './src/features/notifications/services/fcmService';

import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

// Register Firebase Cloud Messaging top-level background handler
fcmService.registerBackgroundHandler();

AppRegistry.registerComponent(appName, () => App);
