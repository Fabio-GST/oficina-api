import type { ApplicationService } from '@adonisjs/core/types'
import { UnidadeDeTrabalhoLucid } from '#shared/frameworks-drivers/unidade-de-trabalho'
import { CaixaDeSaidaSql } from '#shared/frameworks-drivers/banco/caixa-de-saida-sql'
import { RelogioDoSistema } from '#shared/frameworks-drivers/relogio-do-sistema'
import { registroDeFalhasLog } from '#shared/frameworks-drivers/falhas/registro-de-falhas-log'
import { RepositorioDeClientesLucid } from '#modulos/clientes/interface-adapters/gateways/repositorio-de-clientes-lucid'
import { RepositorioDeVeiculosLucid } from '#modulos/veiculos/interface-adapters/gateways/repositorio-de-veiculos-lucid'
import { PRAZOS_PADRAO, type PrazosDaSaga } from '../entities/saga/saga-da-ordem.js'
import { RepositorioDeOrdensServicoLucid } from '../interface-adapters/gateways/repositorio-de-ordens-servico-lucid.js'
import { RepositorioDeSagasSql } from '../interface-adapters/gateways/repositorio-de-sagas-sql.js'
import { PortalDeClientesAdapter } from '../interface-adapters/gateways/acl/portal-de-clientes-adapter.js'
import { PortalDeVeiculosAdapter } from '../interface-adapters/gateways/acl/portal-de-veiculos-adapter.js'
import { CriarOrdemServico } from '../use-cases/criar-ordem-servico.js'
import { EntregarVeiculo } from '../use-cases/gerir-status.js'
import { EmissorDaSaga } from '../use-cases/saga/comandos.js'
import {
  CancelarOrdemServico,
  ReagirAoEventoDaSaga,
  RenegociarOrdemServico,
  VerificarPrazosDaSaga,
} from '../use-cases/saga/orquestrador.js'
import {
  DetalharOrdem,
  ListarOrdens,
  ConsultarAndamento,
  CalcularTempoMedioExecucao,
} from '../use-cases/consultas.js'
import { ListarMinhasOrdens, DetalharMinhaOrdem } from '../use-cases/portal-do-cliente.js'

/** Prazos da Saga: os padrões, ajustáveis por variável de ambiente (minutos). */
async function prazosConfigurados(): Promise<PrazosDaSaga> {
  const { default: env } = await import('#start/env')
  return {
    diagnosticoMinutos: env.get('PRAZO_DIAGNOSTICO_MINUTOS', PRAZOS_PADRAO.diagnosticoMinutos),
    aprovacaoMinutos: env.get('PRAZO_APROVACAO_MINUTOS', PRAZOS_PADRAO.aprovacaoMinutos),
    pagamentoMinutos: env.get('PRAZO_PAGAMENTO_MINUTOS', PRAZOS_PADRAO.pagamentoMinutos),
    respostaMinutos: env.get('PRAZO_RESPOSTA_MINUTOS', PRAZOS_PADRAO.respostaMinutos),
  }
}

/** Composition root do módulo: registra adaptadores e casos de uso no container. */
export function registrarOrdensServico(app: ApplicationService) {
  const c = app.container
  c.singleton(RepositorioDeOrdensServicoLucid, () => new RepositorioDeOrdensServicoLucid())
  c.singleton(
    RepositorioDeSagasSql,
    async () => new RepositorioDeSagasSql(await prazosConfigurados())
  )

  // Adapters ACL para os contextos vizinhos
  c.singleton(
    PortalDeClientesAdapter,
    async (r) => new PortalDeClientesAdapter(await r.make(RepositorioDeClientesLucid))
  )
  c.singleton(
    PortalDeVeiculosAdapter,
    async (r) => new PortalDeVeiculosAdapter(await r.make(RepositorioDeVeiculosLucid))
  )
  c.singleton(
    EmissorDaSaga,
    async (r) =>
      new EmissorDaSaga(
        await r.make(CaixaDeSaidaSql),
        await r.make(PortalDeClientesAdapter),
        await r.make(PortalDeVeiculosAdapter)
      )
  )

  c.bind(
    CriarOrdemServico,
    async (r) =>
      new CriarOrdemServico(
        await r.make(RepositorioDeOrdensServicoLucid),
        await r.make(RepositorioDeSagasSql),
        await r.make(PortalDeClientesAdapter),
        await r.make(PortalDeVeiculosAdapter),
        await r.make(EmissorDaSaga),
        await r.make(UnidadeDeTrabalhoLucid),
        await r.make(RelogioDoSistema)
      )
  )

  // Orquestrador da Saga
  const dependenciasDaSaga = async (r: typeof c) =>
    [
      await r.make(RepositorioDeSagasSql),
      await r.make(RepositorioDeOrdensServicoLucid),
      await r.make(EmissorDaSaga),
      await r.make(UnidadeDeTrabalhoLucid),
      await r.make(RelogioDoSistema),
    ] as const
  c.bind(
    ReagirAoEventoDaSaga,
    async () => new ReagirAoEventoDaSaga(...(await dependenciasDaSaga(c)), registroDeFalhasLog)
  )
  for (const CasoDeUso of [
    RenegociarOrdemServico,
    CancelarOrdemServico,
    VerificarPrazosDaSaga,
  ] as const) {
    c.bind(CasoDeUso, async () => new CasoDeUso(...(await dependenciasDaSaga(c))))
  }

  c.bind(
    EntregarVeiculo,
    async (r) =>
      new EntregarVeiculo(
        await r.make(RepositorioDeOrdensServicoLucid),
        await r.make(RepositorioDeSagasSql),
        await r.make(CaixaDeSaidaSql),
        await r.make(UnidadeDeTrabalhoLucid)
      )
  )

  // Consultas
  for (const CasoDeUso of [DetalharOrdem, DetalharMinhaOrdem] as const) {
    c.bind(
      CasoDeUso,
      async (r) =>
        new CasoDeUso(
          await r.make(RepositorioDeOrdensServicoLucid),
          await r.make(RepositorioDeSagasSql)
        )
    )
  }
  for (const CasoDeUso of [
    ListarOrdens,
    ConsultarAndamento,
    CalcularTempoMedioExecucao,
    ListarMinhasOrdens,
  ] as const) {
    c.bind(CasoDeUso, async (r) => new CasoDeUso(await r.make(RepositorioDeOrdensServicoLucid)))
  }
}
