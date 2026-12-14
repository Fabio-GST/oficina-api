/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| Rotas REST da API da oficina. As URLs seguem a convenção em inglês; o código
| de domínio por trás é escrito na Linguagem Ubíqua em português.
|
*/

import router from '@adonisjs/core/services/router'
import AutoSwagger from 'adonis-autoswagger'
import { middleware } from '#start/kernel'
import swagger from '#config/swagger'
import { obterEspecificacao } from '#start/documentacao'

const AutenticacaoController = () =>
  import('#modulos/autenticacao/interface-adapters/controllers/autenticacao_controller')
const ClientesController = () =>
  import('#modulos/clientes/interface-adapters/controllers/clientes_controller')
const VeiculosController = () =>
  import('#modulos/veiculos/interface-adapters/controllers/veiculos_controller')
const OrdensServicoController = () =>
  import('#modulos/ordens-servico/interface-adapters/controllers/ordens_servico_controller')
const PortalClienteController = () =>
  import('#modulos/ordens-servico/interface-adapters/controllers/portal_cliente_controller')

const HealthController = () => import('#controllers/health_controller')

router.get('/', async () => ({ servico: 'OS Service — Oficina Mecânica', documentacao: '/docs' }))

/*
| Healthcheck: `/health` é o liveness (processo responde); `/health/ready` é o
| readiness (consulta o banco) usado pelo Kubernetes antes de rotear tráfego.
*/
router.get('/health', [HealthController, 'liveness'])
router.get('/health/ready', [HealthController, 'readiness'])

/*
| Documentação OpenAPI / Swagger UI (ver `start/documentacao.ts`): gerada dos
| fontes em desenvolvimento e nos testes; em produção, o `swagger.json` gravado
| antes do build.
*/
router.get('/swagger', () => obterEspecificacao())
router.get('/docs', async () => AutoSwagger.default.ui('/swagger', swagger))

/*
| Rotas públicas
*/
router.post('/auth/login', [AutenticacaoController, 'login'])
router.get('/work-orders/:id/tracking', [OrdensServicoController, 'andamento'])

/*
| Rotas para qualquer portador de JWT válido (admin ou cliente)
*/
router.get('/me', [AutenticacaoController, 'me']).use(middleware.auth())

/*
| Portal do cliente: JWT emitido pela Function Serverless (autenticação por CPF)
| E papel `cliente`. O cliente só enxerga as próprias OS e veículos.
*/
router
  .group(() => {
    router.get('/me/vehicles', [VeiculosController, 'meus'])
    router.get('/me/work-orders', [PortalClienteController, 'minhasOrdens'])
    router.get('/me/work-orders/:id', [PortalClienteController, 'minhaOrdem'])
  })
  .use([middleware.auth(), middleware.papel({ papeis: ['cliente'] })])

/*
| Rotas administrativas: JWT válido E papel `admin`
*/
router
  .group(() => {
    router.post('/auth/register', [AutenticacaoController, 'register'])

    // Clientes
    router.get('/customers', [ClientesController, 'index'])
    router.post('/customers', [ClientesController, 'store'])
    router.get('/customers/by-document/:documento', [ClientesController, 'porDocumento'])
    router.get('/customers/:id', [ClientesController, 'show'])
    router.put('/customers/:id', [ClientesController, 'update'])
    router.delete('/customers/:id', [ClientesController, 'destroy'])

    // Veículos
    router.get('/vehicles', [VeiculosController, 'index'])
    router.post('/vehicles', [VeiculosController, 'store'])
    router.get('/vehicles/by-plate/:placa', [VeiculosController, 'porPlaca'])
    router.get('/vehicles/:id', [VeiculosController, 'show'])
    router.put('/vehicles/:id', [VeiculosController, 'update'])
    router.patch('/vehicles/:id/owner', [VeiculosController, 'vincularCliente'])
    router.delete('/vehicles/:id', [VeiculosController, 'destroy'])

    // Ordens de Serviço
    router.get('/work-orders', [OrdensServicoController, 'index'])
    router.post('/work-orders', [OrdensServicoController, 'store'])
    router.get('/work-orders/:id', [OrdensServicoController, 'show'])
    router.post('/work-orders/:id/renegotiation', [OrdensServicoController, 'renegociar'])
    router.post('/work-orders/:id/cancellation', [OrdensServicoController, 'cancelar'])
    router.post('/work-orders/:id/delivery', [OrdensServicoController, 'entregar'])

    // Métricas
    router.get('/metrics/average-execution-time', [OrdensServicoController, 'tempoMedioExecucao'])
  })
  .use([middleware.auth(), middleware.papel({ papeis: ['admin'] })])
