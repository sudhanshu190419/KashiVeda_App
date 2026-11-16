const ts = require('typescript');
const path = require('path');

const configPath = ts.findConfigFile('./', ts.sys.fileExists, 'tsconfig.json');
const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
const parsedCommandLine = ts.parseJsonConfigFileContent(
  configFile.config,
  ts.sys,
  './'
);

const filesToCheck = [
  path.resolve('src/shared/components/feedback/ActionDialog.tsx'),
  path.resolve('src/features/livekit/hooks/useAutoHideControls.ts'),
  path.resolve('src/features/pandit/screens/PanditLiveSessionScreen.tsx'),
  path.resolve('src/features/booking/screens/CustomerLiveSessionScreen.tsx'),
  path.resolve('src/features/livekit/components/ControlBar.tsx'),
  path.resolve('src/features/livekit/hooks/useLiveKit.ts'),
  path.resolve('__tests__/live_session_ui_layout.test.ts'),
  path.resolve('__tests__/live_sanctum_responsive_matrix.test.ts'),
  path.resolve('__tests__/live_sanctum_auto_hide_controls.test.tsx'),
  path.resolve('__tests__/livekit_automatic_shutdown.test.ts')
];

const program = ts.createProgram(filesToCheck, parsedCommandLine.options);
const diagnostics = [];
for (const file of filesToCheck) {
  const sourceFile = program.getSourceFile(file);
  if (sourceFile) {
    diagnostics.push(...ts.getPreEmitDiagnostics(program, sourceFile));
  }
}

if (diagnostics.length === 0) {
  console.log('SUCCESS: No TypeScript errors in targeted LiveKit files!');
  process.exit(0);
} else {
  diagnostics.forEach(d => {
    const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    if (d.file) {
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
      console.log(`${d.file.fileName} (${line + 1},${character + 1}): ${message}`);
    } else {
      console.log(message);
    }
  });
  process.exit(1);
}
