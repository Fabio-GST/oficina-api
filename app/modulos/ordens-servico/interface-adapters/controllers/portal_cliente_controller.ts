import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { apresentarOrdem, apresentarOrdens } from '../presenters/apresentador-de-ordem-servico.js'
import { ListarMinhasOrdens, DetalharMinhaOrdem } from '../../use-cases/portal-do-cliente.js'

/**
 * Rotas do **cliente autenticado por CPF** (`/me/work-orders`). O id do
 * cliente vem da claim `sub` do JWT emitido pela Function Serverless; nunca
 * da URL ou do corpo. A decisão sobre o orçamento é feita no Billing Service.
 */
@inject()
export default class PortalClienteController {
  constructor(
    private listarMinhasOrdens: ListarMinhasOrdens,
    private detalharMinhaOrdem: DetalharMinhaOrdem
  ) {}

  /**
   * @minhasOrdens
   * @tag Portal do Cliente
   * @summary Lista as Ordens de Serviço do cliente autenticado por CPF
   * @description Requer JWT de **cliente** (`papel: cliente`), emitido pela Function Serverless em `POST /auth/cpf`. Devolve todas as OS do cliente, inclusive encerradas, mais recentes primeiro.
   * @responseBody 200 - [{"id":"uuid","clienteId":"uuid","veiculoId":"uuid","status":"EM_EXECUCAO","prioridade":"NORMAL","descricaoDoProblema":"Barulho na suspensão","orcamento":210,"itens":[],"historico":[],"criadaEm":"2026-01-01T10:00:00.000Z"}] - Ordens do cliente
   * @responseBody 403 - {"erro":{"codigo":"ACESSO_NEGADO","mensagem":"Acesso restrito ao(s) papel(is): cliente."}} - Token de administrador
   */
  async minhasOrdens({ usuarioAutenticado }: HttpContext) {
    return apresentarOrdens(await this.listarMinhasOrdens.executar(usuarioAutenticado!.sub))
  }

  /**
   * @minhaOrdem
   * @tag Portal do Cliente
   * @summary Detalha uma OS do cliente: itens, orçamento vigente e link de pagamento
   * @description Com o orçamento pronto, `orcamentoId` identifica a decisão a tomar em `POST /billing/me/budgets/{orcamentoId}/approval` (ou `/refusal`). Depois da aprovação, `linkDePagamento` leva ao checkout do Mercado Pago.
   * @paramPath id - Identificador (UUID) da OS - @type(string)
   * @responseBody 200 - {"id":"uuid","clienteId":"uuid","veiculoId":"uuid","status":"AGUARDANDO_PAGAMENTO","prioridade":"NORMAL","descricaoDoProblema":"Barulho na suspensão","orcamento":210,"itens":[{"id":"uuid","tipo":"PECA","referenciaId":"uuid","descricao":"Óleo 5W30","precoUnitario":45,"quantidade":2,"subtotal":90}],"historico":[{"status":"RECEBIDA","ocorridoEm":"2026-01-01T10:00:00.000Z"}],"criadaEm":"2026-01-01T10:00:00.000Z","orcamentoId":"uuid","linkDePagamento":"https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1"} - OS do cliente
   * @responseBody 404 - {"erro":{"codigo":"RECURSO_NAO_ENCONTRADO","mensagem":"Ordem de Serviço não encontrada."}} - OS inexistente ou de outro cliente
   */
  async minhaOrdem({ params, usuarioAutenticado }: HttpContext) {
    return apresentarOrdem(
      await this.detalharMinhaOrdem.executar({
        clienteId: usuarioAutenticado!.sub,
        ordemId: params.id,
      })
    )
  }
}
