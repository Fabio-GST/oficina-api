// Cenários BDD da Saga ponta a ponta. Rodam contra o ambiente de
// e2e/docker-compose.yml: ver e2e/README.md.
export default {
  paths: ['e2e/features/**/*.feature'],
  import: ['e2e/suporte/**/*.ts', 'e2e/passos/**/*.ts'],
  format: ['progress-bar', 'summary', 'html:e2e/relatorio/saga.html'],
}
