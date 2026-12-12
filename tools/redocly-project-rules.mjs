function isSecurityRequirement(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  );
}

function protectedOperationDocumentsUnauthorized() {
  let defaultSecurity;

  return {
    Root(root) {
      defaultSecurity = root.security;
    },
    Operation(operation, { report, location }) {
      const security = Object.hasOwn(operation, 'security') ? operation.security : defaultSecurity;
      // An empty list overrides the root; an empty requirement is an anonymous alternative.
      const protectedOperation =
        Array.isArray(security) && security.length > 0 && security.every(isSecurityRequirement);

      if (protectedOperation && !Object.hasOwn(operation.responses ?? {}, '401')) {
        report({
          message: 'A protected operation must document a 401 response.',
          location: location.child(['responses', '401']),
        });
      }
    },
  };
}

function documentLocalReferences() {
  return {
    ref(reference, { report, location }) {
      if (typeof reference.$ref === 'string' && !reference.$ref.startsWith('#')) {
        report({
          message: 'Use a document-local OpenAPI reference beginning with #.',
          location: location.child('$ref'),
        });
      }
    },
  };
}

export default function projectRules() {
  return {
    id: 'project',
    rules: {
      oas3: {
        'protected-operation-401': protectedOperationDocumentsUnauthorized,
        'document-local-refs': documentLocalReferences,
      },
    },
  };
}
