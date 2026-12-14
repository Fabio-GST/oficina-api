import { test } from '@japa/runner'
import type {
  AtributosDeTelemetria,
  NomeEventoDeTelemetria,
  Telemetria,
} from '#shared/use-cases/telemetria'
import { MonitorarFilas, type MedidorDeFila } from '#shared/use-cases/monitorar-filas'
import { MedidorSqs } from '#shared/frameworks-drivers/mensageria/medidor-sqs'
import {
  CompensacaoDaSagaIniciada,
  PrazoDaSagaVencido,
  SagaEncerrada,
} from '#modulos/ordens-servico/entities/eventos/eventos-da-saga'
import {
  RegistrarCompensacaoDaSaga,
  RegistrarEncerramentoDaSaga,
  RegistrarPrazoVencidoDaSaga,
} from '#politicas/registrar-telemetria-da-saga'

function telemetriaFake() {
  const eventos: { nome: NomeEventoDeTelemetria; atributos: AtributosDeTelemetria }[] = []
  const telemetria: Telemetria = {
    registrarEvento(nome, atributos) {
      eventos.push({ nome, atributos })
    },
  }
  return { telemetria, eventos }
}

const AGORA = new Date('2026-12-14T12:00:00.000Z')

test.group('Políticas de telemetria da Saga', () => {
  test('SagaEncerrada vira evento com estado, desfecho e duração', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    const politica = new RegistrarEncerramentoDaSaga(telemetria)
    assert.equal(politica.evento, 'saga.encerrada')
    await politica.manipular(
      new SagaEncerrada('s-1', 'os-1', 'COMPENSADA', 'RECUSADA', 'recusado', 1500, AGORA)
    )
    await politica.manipular(new SagaEncerrada('s-2', 'os-2', 'CONCLUIDA', null, null, 10, AGORA))
    assert.deepEqual(eventos, [
      {
        nome: 'SagaEncerrada',
        atributos: {
          sagaId: 's-1',
          ordemServicoId: 'os-1',
          estado: 'COMPENSADA',
          desfecho: 'RECUSADA',
          motivo: 'recusado',
          duracaoMs: 1500,
        },
      },
      {
        nome: 'SagaEncerrada',
        atributos: {
          sagaId: 's-2',
          ordemServicoId: 'os-2',
          estado: 'CONCLUIDA',
          desfecho: '',
          motivo: '',
          duracaoMs: 10,
        },
      },
    ])
  })

  test('compensação iniciada e prazo vencido viram eventos', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    const compensacao = new RegistrarCompensacaoDaSaga(telemetria)
    const prazo = new RegistrarPrazoVencidoDaSaga(telemetria)
    assert.equal(compensacao.evento, 'saga.compensacao-iniciada')
    assert.equal(prazo.evento, 'saga.prazo-vencido')
    await compensacao.manipular(
      new CompensacaoDaSagaIniciada('s-1', 'os-1', 'PAGAMENTO', 'saldo', AGORA)
    )
    await prazo.manipular(
      new PrazoDaSagaVencido('s-1', 'os-1', 'ORCAMENTO', 'EM_ANDAMENTO', 7000, AGORA)
    )
    assert.deepEqual(eventos, [
      {
        nome: 'SagaCompensacaoIniciada',
        atributos: { sagaId: 's-1', ordemServicoId: 'os-1', passo: 'PAGAMENTO', motivo: 'saldo' },
      },
      {
        nome: 'SagaPrazoVencido',
        atributos: {
          sagaId: 's-1',
          ordemServicoId: 'os-1',
          passo: 'ORCAMENTO',
          estado: 'EM_ANDAMENTO',
          atrasoMs: 7000,
        },
      },
    ])
  })
})

test.group('Monitoramento das filas', () => {
  const medidor = (visiveis: number, emProcessamento = 0): MedidorDeFila => ({
    medir: async () => ({ visiveis, emProcessamento }),
  })

  test('registra a profundidade da fila e da DLQ', async ({ assert }) => {
    const { telemetria, eventos } = telemetriaFake()
    await new MonitorarFilas(
      'os',
      [
        { papel: 'principal', medidor: medidor(3, 2) },
        { papel: 'dlq', medidor: medidor(1) },
      ],
      telemetria
    ).executar()
    assert.deepEqual(eventos, [
      {
        nome: 'FilaDeMensagens',
        atributos: { servico: 'os', fila: 'principal', visiveis: 3, emProcessamento: 2 },
      },
      {
        nome: 'FilaDeMensagens',
        atributos: { servico: 'os', fila: 'dlq', visiveis: 1, emProcessamento: 0 },
      },
    ])
  })

  test('uma fila ilegível não impede a medição da outra, e o erro volta ao laço', async ({
    assert,
  }) => {
    const { telemetria, eventos } = telemetriaFake()
    const quebrado: MedidorDeFila = {
      medir: async () => {
        throw new Error('AccessDenied')
      },
    }
    await assert.rejects(
      () =>
        new MonitorarFilas(
          'os',
          [
            { papel: 'principal', medidor: quebrado },
            { papel: 'dlq', medidor: medidor(4) },
          ],
          telemetria
        ).executar(),
      'AccessDenied'
    )
    assert.deepEqual(
      eventos.map((e) => e.atributos.fila),
      ['dlq']
    )
  })

  test('MedidorSqs lê os atributos aproximados da fila', async ({ assert }) => {
    const enviados: any[] = []
    const respostas = [
      {
        Attributes: {
          ApproximateNumberOfMessages: '5',
          ApproximateNumberOfMessagesNotVisible: '2',
        },
      },
      {},
    ]
    const medidorSqs = new MedidorSqs('https://sqs/dlq', {
      send: (async (comando: any) => {
        enviados.push({ nome: comando.constructor.name, ...comando.input })
        return respostas.shift()
      }) as any,
    })
    assert.deepEqual(await medidorSqs.medir(), { visiveis: 5, emProcessamento: 2 })
    assert.deepEqual(await medidorSqs.medir(), { visiveis: 0, emProcessamento: 0 })
    assert.deepEqual(enviados[0], {
      nome: 'GetQueueAttributesCommand',
      QueueUrl: 'https://sqs/dlq',
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    })
  })
})
