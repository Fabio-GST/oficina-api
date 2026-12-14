import { test } from '@japa/runner'
import type { Transporter } from 'nodemailer'
import {
  descreverErro,
  TelemetriaNula,
  type AtributosDeTelemetria,
  type NomeEventoDeTelemetria,
  type Telemetria,
} from '#shared/use-cases/telemetria'
import { ServicoDeNotificacaoEmail } from '#shared/frameworks-drivers/notificacao/servico-de-notificacao-email'
import { OrdemServicoAberta } from '#modulos/ordens-servico/entities/eventos/ordem-servico-aberta'
import { StatusDaOrdemAlterado } from '#modulos/ordens-servico/entities/eventos/status-da-ordem-alterado'
import { StatusOS } from '#modulos/ordens-servico/entities/objetos-de-valor/status-ordem-servico'
import type { OrdemServicoDTO } from '#modulos/ordens-servico/use-cases/dtos'
import {
  RegistrarCriacaoDaOS,
  RegistrarMudancaDeStatusDaOS,
} from '#politicas/registrar-telemetria-da-os'

interface EventoRegistrado {
  nome: NomeEventoDeTelemetria
  atributos: AtributosDeTelemetria
}

/** Telemetria fake: guarda os eventos em memória para asserção. */
function telemetriaFake() {
  const eventos: EventoRegistrado[] = []
  const telemetria: Telemetria = {
    registrarEvento(nome, atributos) {
      eventos.push({ nome, atributos })
    },
  }
  return { telemetria, eventos }
}

function ordemFake(historico: OrdemServicoDTO['historico']): OrdemServicoDTO {
  return {
    id: 'os-1',
    clienteId: 'c-1',
    veiculoId: 'v-1',
    status: historico.at(-1)?.status ?? 'RECEBIDA',
    prioridade: 'NORMAL',
    descricaoDoProblema: '',
    orcamento: 0,
    itens: [],
    historico,
    criadaEm: '2026-01-01T00:00:00.000Z',
  }
}

test.group('Telemetria: porta e utilitários', () => {
  test('TelemetriaNula descarta os eventos sem falhar', ({ assert }) => {
    const nula = new TelemetriaNula()
    assert.doesNotThrow(() => nula.registrarEvento('OrdemServicoCriada', { ordemServicoId: 'x' }))
  })

  test('descreverErro resume Error e valores arbitrários', ({ assert }) => {
    assert.equal(descreverErro(new TypeError('boom')), 'TypeError: boom')
    assert.equal(descreverErro('texto'), 'texto')
  })
})

test.group('Políticas de telemetria da OS', () => {
  test('OS aberta registra OrdemServicoCriada com os ids', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    const politica = new RegistrarCriacaoDaOS(telemetria)

    assert.equal(politica.evento, 'ordem-servico.aberta')
    await politica.manipular(new OrdemServicoAberta('os-1', 'c-1', 'v-1'))

    assert.deepEqual(eventos, [
      {
        nome: 'OrdemServicoCriada',
        atributos: { ordemServicoId: 'os-1', clienteId: 'c-1', veiculoId: 'v-1' },
      },
    ])
  })

  test('transição registra OrdemServicoMudouStatus com de/para/duracaoMs do histórico', async ({
    assert,
  }) => {
    const { telemetria, eventos } = telemetriaFake()
    const politica = new RegistrarMudancaDeStatusDaOS(
      async () =>
        ordemFake([
          { status: 'RECEBIDA', ocorridoEm: '2026-01-01T10:00:00.000Z' },
          { status: 'EM_DIAGNOSTICO', ocorridoEm: '2026-01-01T10:05:00.000Z' },
          { status: 'AGUARDANDO_APROVACAO', ocorridoEm: '2026-01-01T10:30:00.000Z' },
          { status: 'AGUARDANDO_PAGAMENTO', ocorridoEm: '2026-01-01T11:00:00.000Z' },
        ]),
      telemetria
    )

    assert.equal(politica.evento, 'ordem-servico.status-alterado')
    await politica.manipular(
      new StatusDaOrdemAlterado(
        'os-1',
        StatusOS.AGUARDANDO_APROVACAO,
        StatusOS.AGUARDANDO_PAGAMENTO
      )
    )

    assert.deepEqual(eventos, [
      {
        nome: 'OrdemServicoMudouStatus',
        atributos: {
          ordemServicoId: 'os-1',
          de: 'AGUARDANDO_APROVACAO',
          para: 'AGUARDANDO_PAGAMENTO',
          duracaoMs: 30 * 60 * 1000,
        },
      },
    ])
  })

  test('transições do mesmo commit medem cada uma pela sua entrada no histórico', async ({
    assert,
  }) => {
    const { telemetria, eventos } = telemetriaFake()
    const politica = new RegistrarMudancaDeStatusDaOS(
      async () =>
        ordemFake([
          { status: 'RECEBIDA', ocorridoEm: '2026-01-01T10:00:00.000Z' },
          { status: 'EM_DIAGNOSTICO', ocorridoEm: '2026-01-01T10:10:00.000Z' },
          { status: 'AGUARDANDO_APROVACAO', ocorridoEm: '2026-01-01T10:10:00.000Z' },
        ]),
      telemetria
    )

    await politica.manipular(
      new StatusDaOrdemAlterado('os-1', StatusOS.RECEBIDA, StatusOS.EM_DIAGNOSTICO)
    )

    assert.equal(eventos[0].atributos.duracaoMs, 10 * 60 * 1000)
  })

  test('sem o registro no histórico, a duração é 0', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    const politica = new RegistrarMudancaDeStatusDaOS(
      async () => ordemFake([{ status: 'RECEBIDA', ocorridoEm: '2026-01-01T10:00:00.000Z' }]),
      telemetria
    )

    await politica.manipular(
      new StatusDaOrdemAlterado('os-1', StatusOS.RECEBIDA, StatusOS.CANCELADA)
    )

    assert.equal(eventos[0].atributos.duracaoMs, 0)
    assert.equal(eventos[0].atributos.para, 'CANCELADA')
  })

  test('datas inválidas no histórico resultam em duracaoMs 0', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    const politica = new RegistrarMudancaDeStatusDaOS(
      async () =>
        ordemFake([
          { status: 'EM_EXECUCAO', ocorridoEm: '' },
          { status: 'FINALIZADA', ocorridoEm: '2026-01-01T11:00:00.000Z' },
        ]),
      telemetria
    )

    await politica.manipular(
      new StatusDaOrdemAlterado('os-1', StatusOS.EM_EXECUCAO, StatusOS.FINALIZADA)
    )

    assert.equal(eventos[0].atributos.duracaoMs, 0)
  })
})

test.group('Telemetria: falhas de integração', () => {
  test('falha no SMTP registra IntegracaoFalhou { integracao: email }', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    const transporte = {
      sendMail: async () => {
        throw new Error('SMTP indisponível')
      },
    } as unknown as Transporter
    const servico = new ServicoDeNotificacaoEmail(
      transporte,
      { remetente: 'oficina@teste.com' },
      telemetria
    )

    await servico.notificarCliente('Olá', { destinatarioEmail: 'maria@teste.com' })

    assert.lengthOf(eventos, 1)
    assert.equal(eventos[0].nome, 'IntegracaoFalhou')
    assert.equal(eventos[0].atributos.integracao, 'email')
    assert.equal(eventos[0].atributos.erro, 'Error: SMTP indisponível')
  })

  test('e-mail enviado com sucesso não registra falha', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    const transporte = { sendMail: async () => {} } as unknown as Transporter
    const servico = new ServicoDeNotificacaoEmail(
      transporte,
      { remetente: 'oficina@teste.com' },
      telemetria
    )

    await servico.notificarCliente('Olá', { destinatarioEmail: 'maria@teste.com' })

    assert.lengthOf(eventos, 0)
  })
})
