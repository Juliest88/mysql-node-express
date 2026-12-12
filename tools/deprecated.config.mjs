import node from 'eslint-plugin-n';
import tseslint from 'typescript-eslint';

export default [
  { ignores: ['node_modules/**', 'tools/node_modules/**', 'coverage/**'] },
  {
    files: ['src/**/*.ts', 'scripts/**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { n: node },
    rules: { 'n/no-deprecated-api': 'error' },
  },
];
