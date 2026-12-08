// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    // App text renders in Inter through `AppText` (components/AppText.tsx).
    files: ['**/*.{ts,tsx}'],
    ignores: ['components/AppText.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react-native',
              importNames: ['Text'],
              allowTypeImports: true,
              message: 'Import AppText from components/AppText.tsx so app text renders in Inter.',
            },
          ],
        },
      ],
    },
  },
  {
    ignores: ['dist/*', 'artifacts/ui/**'],
  },
]);
