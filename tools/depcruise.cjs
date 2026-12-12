const layerRoot = '^src/(?:(?:modules/(?:auth|users)|shared)/)?';

module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'domain-independent',
      severity: 'error',
      from: { path: `${layerRoot}(models|constants)/` },
      to: {
        path: `${layerRoot}(controllers|routes|middleware|services|repositories|db|infrastructure)/`,
      },
    },
    {
      name: 'controller-no-db',
      severity: 'error',
      from: { path: `${layerRoot}controllers/` },
      to: { path: `${layerRoot}(db|repositories|infrastructure)/` },
    },
  ],
  options: { doNotFollow: { path: 'node_modules' } },
};
