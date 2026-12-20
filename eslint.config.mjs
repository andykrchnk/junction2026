import hooks from 'eslint-plugin-react-hooks';
import imports from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

const layers = ['routes', 'pages', 'widgets', 'features', 'entities', '{shared,components/ui}'];

function restrictImports(directories) {
    return ['error', { patterns: [{ group: directories.flatMap((dir) => [`@/${dir}`, `@/${dir}/**`, `**/${dir}`, `**/${dir}/**`]), message: 'Import only from lower layers.' }] }];
}

export default tseslint.config(
    { ignores: ['**/node_modules/**', '**/dist/**', '**/.output/**', '**/.tanstack/**', '**/routeTree.gen.ts', 'research/**'] },
    ...tseslint.configs.recommended,
    {
        plugins: { 'simple-import-sort': imports },
        rules: {
            '@typescript-eslint/consistent-type-imports': 'error',
            '@typescript-eslint/no-explicit-any': 'error',
            'simple-import-sort/imports': ['warn', { groups: [['^\\u0000'], ['^node:'], ['^@?\\w'], ['^@repo/', '^@/'], ['^\\.']] }],
        },
    },
    {
        files: ['apps/app/src/**/*.{ts,tsx}'],
        plugins: { 'react-hooks': hooks },
        rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
    },
    ...layers.slice(1).map((layer, index) => ({
        files: [`apps/app/src/${layer}/**/*.{ts,tsx}`],
        rules: { 'no-restricted-imports': restrictImports(layers.slice(0, index + 1)) },
    })),
    {
        files: ['apps/server/src/trpc/routers/**/*.ts'],
        rules: { 'no-restricted-imports': restrictImports(['db']) },
    },
    {
        files: ['apps/server/src/services/**/*.ts'],
        rules: { 'no-restricted-imports': restrictImports(['trpc/routers', 'app']) },
    },
    {
        files: ['apps/server/src/services/**/*.service.ts'],
        rules: {
            'no-restricted-syntax': [
                'warn',
                { selector: 'ExportDefaultDeclaration, ExportNamedDeclaration > FunctionDeclaration', message: 'Expose operations through a named $$domainService object.' },
                { selector: 'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator:not([id.name=/^\\$\\$.+Service$/])', message: 'Name the service $$domainService.' },
                {
                    selector: "FunctionDeclaration[params.length>1], FunctionDeclaration[params.length=1]:not([params.0.type='ObjectPattern'])",
                    message: 'Use a single destructured object for service inputs.',
                },
            ],
        },
    },
);
