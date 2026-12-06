import node from 'eslint-plugin-n';

export default [
  { ignores: ['node_modules/**', 'tools/node_modules/**', 'coverage/**'] },
  {
    files: ['src/**/*.js', 'scripts/**/*.js'],
    plugins: { n: node },
    rules: { 'n/no-deprecated-api': 'error' },
  },
];
