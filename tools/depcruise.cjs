module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'domain-independent',
      severity: 'error',
      from: { path: '^src/(models|constants)/' },
      to: { path: '^src/(controllers|routes|middleware|services|repositories|db|infrastructure)/' },
    },
    {
      name: 'controller-no-db',
      severity: 'error',
      from: { path: '^src/controllers/' },
      to: { path: '^src/(db|repositories|infrastructure)/' },
    },
  ],
  options: { doNotFollow: { path: 'node_modules' } },
};
