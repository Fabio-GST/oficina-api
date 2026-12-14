import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import {
  apresentarOrdens,
  apresentarOrdem,
  apresentarAndamento,
  apresentarTempoMedio,
} from '../presenters/apresentador-de-ordem-servico.js'
import { CriarOrdemServico } from '../../use-cases/criar-ordem-servico.js'
import { EntregarVeiculo } from '../../use-cases/gerir-status.js'
import { CancelarOrdemServico, RenegociarOrdemServico } from '../../use-cases/saga/orquestrador.js'
import {
  DetalharOrdem,
  ListarOrdens,
  ConsultarAndamento,
  CalcularTempoMedioExecucao,
} from '../../use-cases/consultas.js'
import {
  criarOrdemServicoValidator,
  cancelarOrdemServicoValidator,
} from '../../frameworks-drivers/validadores/ordem_servico_validadores.js'

/**
 * Rotas administrativas da OS. O andamento (diagnóstico, orçamento, pagamento e
 * execução) é conduzido pela Saga a partir das respostas dos outros serviços;
 * aqui a oficina abre a OS, acompanha, renegocia, cancela e entrega.
 */
@inject()
export default class OrdensServicoController {
  constructor(
    private criarOrdemServico: CriarOrdemServico,
    private renegociarOrdemServico: RenegociarOrdemServico,
    private cancelarOrdemServico: CancelarOrdemServico,
    private entregarVeiculo: EntregarVeiculo,
    private detalharOrdem: DetalharOrdem,
    private listarOrdens: ListarOrdens,
    private consultarAndamento: ConsultarAndamento,
    private calcularTempoMedioExecucao: CalcularTempoMedioExecucao
  ) {}

  /**
   * @index
   * @tag Ordens de Serviço
   * @summary Lista a fila de OS em andamento
   * @description Exclui as OS em estado terminal e ordena por status (Em Execução, Aguardando Pagamento, Aguardando Aprovação, Em Diagnóstico, Recebida), as mais antigas primeiro.
   * @responseBody 200 - [{"id":"uuid","clienteId":"uuid","veiculoId":"uuid","status":"RECEBIDA","prioridade":"NORMAL","descricaoDoProblema":"Barulho na suspensão","orcamento":0,"itens":[],"historico":[],"criadaEm":"2026-01-01T10:00:00.000Z"}] - Lista de OS
   */
  async index() {
    return apresentarOrdens(await this.listarOrdens.executar())
  }

  /**
   * @show
   * @tag Ordens de Serviço
   * @summary Detalha uma OS com o andamento da sua Saga
   * @description `saga` mostra o passo em curso, o prazo, as compensações pendentes e o histórico de mensagens (ADR 0008).
   * @paramPath id - Identificador (UUID) da OS - @type(string)
   * @responseBody 200 - {"id":"uuid","status":"AGUARDANDO_PAGAMENTO","prioridade":"NORMAL","descricaoDoProblema":"Barulho na suspensão","orcamento":210,"itens":[{"id":"uuid","tipo":"PECA","referenciaId":"uuid","descricao":"Óleo 5W30","precoUnitario":45,"quantidade":2,"subtotal":90}],"historico":[{"status":"RECEBIDA","ocorridoEm":"2026-01-01T10:00:00.000Z"}],"criadaEm":"2026-01-01T10:00:00.000Z","saga":{"id":"uuid","estado":"EM_ANDAMENTO","passo":"PAGAMENTO","revisao":1,"prazoDoPasso":"2026-01-03T10:00:00.000Z","orcamentoId":"uuid","pagamentoId":"uuid","linkDePagamento":"https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1","compensacoesPendentes":["CancelarDiagnostico","CancelarOrcamento"],"historico":[{"em":"2026-01-01T10:00:00.000Z","evento":"SagaIniciada"}]}} - OS encontrada
   * @responseBody 404 - {"erro":{"codigo":"RECURSO_NAO_ENCONTRADO","mensagem":"Ordem de Serviço não encontrada."}} - OS inexistente
   */
  async show({ params }: HttpContext) {
    return apresentarOrdem(await this.detalharOrdem.executar(params.id))
  }

  /**
   * @store
   * @tag Ordens de Serviço
   * @summary Abre uma Ordem de Serviço e inicia a sua Saga
   * @description Grava a OS e, na mesma transação, o comando `IniciarDiagnostico` para o Execução Service. Serviços e peças entram pelo diagnóstico; o orçamento é gerado pelo Billing Service.
   * @requestBody {"clienteId":"uuid","veiculoId":"uuid","descricaoDoProblema":"Barulho na suspensão dianteira","prioridade":"NORMAL"}
   * @responseBody 201 - {"id":"uuid","clienteId":"uuid","veiculoId":"uuid","status":"RECEBIDA","prioridade":"NORMAL","descricaoDoProblema":"Barulho na suspensão dianteira","orcamento":0,"itens":[],"historico":[{"status":"RECEBIDA","ocorridoEm":"2026-01-01T10:00:00.000Z"}],"criadaEm":"2026-01-01T10:00:00.000Z"} - OS aberta
   * @responseBody 404 - {"erro":{"codigo":"RECURSO_NAO_ENCONTRADO","mensagem":"Cliente não encontrado."}} - Cliente ou veículo inexistente
   * @responseBody 422 - {"erro":{"codigo":"REGRA_DE_NEGOCIO_VIOLADA","mensagem":"O veículo informado não pertence ao cliente."}} - Regra de negócio violada
   */
  async store({ request, response }: HttpContext) {
    const dados = await request.validateUsing(criarOrdemServicoValidator)
    const ordem = await this.criarOrdemServico.executar(dados)
    return response.created(apresentarOrdem(ordem))
  }

  /**
   * @renegociar
   * @tag Ordens de Serviço
   * @summary Renegocia o orçamento (AGUARDANDO_APROVACAO → EM_DIAGNOSTICO)
   * @description Cancela o orçamento vigente no Billing e pede ao Execução uma nova revisão do diagnóstico.
   * @paramPath id - Identificador (UUID) da OS - @type(string)
   * @responseBody 202 - {"id":"uuid","status":"EM_DIAGNOSTICO","saga":{"revisao":2}} - Nova revisão pedida
   * @responseBody 404 - {"erro":{"codigo":"RECURSO_NAO_ENCONTRADO","mensagem":"Ordem de Serviço não encontrada."}} - OS inexistente
   * @responseBody 422 - {"erro":{"codigo":"REGRA_DE_NEGOCIO_VIOLADA","mensagem":"Só é possível renegociar enquanto o orçamento aguarda a decisão do cliente."}} - Estado inválido
   */
  async renegociar({ params, response }: HttpContext) {
    await this.renegociarOrdemServico.executar(params.id)
    return response.accepted(apresentarOrdem(await this.detalharOrdem.executar(params.id)))
  }

  /**
   * @cancelar
   * @tag Ordens de Serviço
   * @summary Cancela a OS antes da execução, compensando o que já foi feito
   * @description A Saga envia as compensações em ordem inversa (liberar reservas, estornar pagamento, cancelar orçamento, cancelar diagnóstico). A OS passa a CANCELADA quando todas forem confirmadas.
   * @paramPath id - Identificador (UUID) da OS - @type(string)
   * @requestBody {"motivo":"Cliente desistiu do reparo"}
   * @responseBody 202 - {"id":"uuid","status":"AGUARDANDO_PAGAMENTO","saga":{"estado":"COMPENSANDO","compensacoesPendentes":["CancelarDiagnostico"]}} - Compensação iniciada
   * @responseBody 404 - {"erro":{"codigo":"RECURSO_NAO_ENCONTRADO","mensagem":"Ordem de Serviço não encontrada."}} - OS inexistente
   * @responseBody 422 - {"erro":{"codigo":"REGRA_DE_NEGOCIO_VIOLADA","mensagem":"A OS só pode ser cancelada antes de entrar na fila de execução."}} - Estado inválido
   */
  async cancelar({ params, request, response }: HttpContext) {
    const { motivo } = await request.validateUsing(cancelarOrdemServicoValidator)
    await this.cancelarOrdemServico.executar(params.id, motivo)
    return response.accepted(apresentarOrdem(await this.detalharOrdem.executar(params.id)))
  }

  /**
   * @entregar
   * @tag Ordens de Serviço
   * @summary Entrega o veículo ao cliente (FINALIZADA → ENTREGUE)
   * @paramPath id - Identificador (UUID) da OS - @type(string)
   * @responseBody 200 - {"id":"uuid","status":"ENTREGUE","orcamento":210,"itens":[],"historico":[]} - Veículo entregue
   * @responseBody 404 - {"erro":{"codigo":"RECURSO_NAO_ENCONTRADO","mensagem":"Ordem de Serviço não encontrada."}} - OS inexistente
   * @responseBody 422 - {"erro":{"codigo":"REGRA_DE_NEGOCIO_VIOLADA","mensagem":"Transição de status inválida."}} - Estado inválido
   */
  async entregar({ params }: HttpContext) {
    return apresentarOrdem(await this.entregarVeiculo.executar(params.id))
  }

  /**
   * @andamento
   * @tag Ordens de Serviço
   * @summary Acompanhamento público da OS (sem autenticação)
   * @paramPath id - Identificador (UUID) da OS - @type(string)
   * @responseBody 200 - {"id":"uuid","status":"EM_EXECUCAO","orcamento":210,"historico":[{"status":"RECEBIDA","ocorridoEm":"2026-01-01T10:00:00.000Z"}]} - Andamento da OS
   * @responseBody 404 - {"erro":{"codigo":"RECURSO_NAO_ENCONTRADO","mensagem":"Ordem de Serviço não encontrada."}} - OS inexistente
   */
  async andamento({ params }: HttpContext) {
    return apresentarAndamento(await this.consultarAndamento.executar(params.id))
  }

  /**
   * @tempoMedioExecucao
   * @tag Ordens de Serviço
   * @summary Tempo médio de execução das OS (EM_EXECUCAO → FINALIZADA)
   * @responseBody 200 - {"tempoMedioMinutos":42,"ordensConsideradas":7} - Métrica calculada
   */
  async tempoMedioExecucao() {
    return apresentarTempoMedio(await this.calcularTempoMedioExecucao.executar())
  }
}
