# ADR 0012 — A Function de autenticação por CPF é um componente do OS Service

- **Status:** Aceito
- **Data:** 2026-12-14

## Contexto

A Function Serverless `oficina-auth-lambda` (RFC 0003) autentica o cliente pelo CPF consultando a
tabela `clientes` diretamente no MySQL (ADR 0005). A Fase 4 determina que **nenhum serviço acesse
o banco de outro serviço**. Com a divisão do ADR 0007, a tabela `clientes` pertence ao OS Service,
e é preciso definir se a Function é um serviço à parte.

## Decisão

A Function é tratada como **componente de implantação do OS Service**, e não como um
microsserviço distinto:

- Pertence ao mesmo contexto delimitado (identidade e cadastro de clientes) e ao mesmo time.
- Tem acesso **somente de leitura** e apenas às colunas `id`, `nome`, `documento` e `ativo` da
  tabela `clientes`, por um usuário de banco dedicado com `SELECT` restrito a essas colunas.
- Qualquer migração que altere essas colunas só é aceita junto com a alteração correspondente na
  Function; a dependência fica registrada no modelo de dados e no README dos dois repositórios.
- O Billing Service e o Execução Service **não** têm credenciais nem rota de rede para o MySQL
  do OS Service: o security group do RDS libera apenas os pods do OS Service e a Function.

## Consequências

**Positivas**

- A autenticação continua disponível mesmo com os pods do OS Service fora do ar.
- Nenhuma mudança na Function nesta fase; o esforço vai para a Saga.
- A regra do enunciado é respeitada entre os três microsserviços, com isolamento verificável na
  rede e nas credenciais.

**Negativas**

- Um serviço lógico passa a ter dois artefatos em dois repositórios acessando o mesmo banco; a
  fronteira depende de disciplina e de documentação.
- A leitura pode ser interpretada como acesso entre serviços. Mitigação: este ADR, o usuário de
  banco restrito e a alternativa abaixo, que pode ser adotada sem alterar o contrato do JWT.

## Alternativas consideradas

- **Function chama um endpoint interno do OS Service** (`GET /interno/clientes/por-documento`):
  elimina o acesso ao banco, mas faz a autenticação depender da disponibilidade dos pods,
  acrescenta latência e exige um token de serviço. É o caminho de migração caso a leitura direta
  seja questionada.
- **Mover a autenticação por CPF para dentro do OS Service**: abandonaria a Function Serverless
  exigida na Fase 3.
- **Cópia dos clientes em um armazenamento próprio da Function, alimentada por evento**:
  isolamento completo, com mais uma tabela e consistência eventual no bloqueio de clientes
  inativos.
