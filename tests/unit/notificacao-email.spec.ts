import { test } from '@japa/runner'
import type { Transporter } from 'nodemailer'
import { ServicoDeNotificacaoEmail } from '#shared/frameworks-drivers/notificacao/servico-de-notificacao-email'
import {
  AVISOS_DE_STATUS,
  NotificarAberturaDaOS,
  NotificarClienteSobreOS,
} from '#politicas/notificar-cliente-sobre-os'
import { OrdemServicoAberta } from '#modulos/ordens-servico/entities/eventos/ordem-servico-aberta'
import { StatusDaOrdemAlterado } from '#modulos/ordens-servico/entities/eventos/status-da-ordem-alterado'
import { StatusOS } from '#modulos/ordens-servico/entities/objetos-de-valor/status-ordem-servico'

interface EmailEnviado {
  from: string
  to: string
  subject: string
  text: string
}

/** Transporte fake: captura os envios sem tocar em SMTP real. */
function transporteFake(falhar = false) {
  const enviados: EmailEnviado[] = []
  const transporte = {
    sendMail: async (mensagem: EmailEnviado) => {
      if (falhar) throw new Error('SMTP indisponível')
      enviados.push(mensagem)
    },
  } as unknown as Transporter
  return { transporte, enviados }
}

test.group('ServicoDeNotificacaoEmail', () => {
  test('envia e-mail ao cliente usando o destinatário do contexto', async ({ assert }) => {
    const { transporte, enviados } = transporteFake()
    const servico = new ServicoDeNotificacaoEmail(transporte, { remetente: 'oficina@teste.com' })

    await servico.notificarCliente('Seu orçamento está pronto.', {
      destinatarioEmail: 'maria@teste.com',
      destinatarioNome: 'Maria',
    })

    assert.lengthOf(enviados, 1)
    assert.equal(enviados[0].to, 'maria@teste.com')
    assert.equal(enviados[0].from, 'oficina@teste.com')
    assert.equal(enviados[0].text, 'Seu orçamento está pronto.')
  })

  test('sem destinatário conhecido, não envia (apenas registra em log)', async ({ assert }) => {
    const { transporte, enviados } = transporteFake()
    const servico = new ServicoDeNotificacaoEmail(transporte, { remetente: 'oficina@teste.com' })

    await servico.notificarCliente('Mensagem sem destinatário.')

    assert.lengthOf(enviados, 0)
  })

  test('falha no envio não propaga (notificação não derruba o fluxo)', async () => {
    const { transporte } = transporteFake(true)
    const servico = new ServicoDeNotificacaoEmail(transporte, { remetente: 'oficina@teste.com' })

    // Não deve lançar.
    await servico.notificarCliente('Qualquer mensagem.', {
      destinatarioEmail: 'maria@teste.com',
    })
  })
})

test.group('Avisos ao cliente sobre a OS', () => {
  function notificacaoFake() {
    const notificacoes: { mensagem: string; contexto?: Record<string, unknown> }[] = []
    const notificacao = {
      notificarCliente: async (mensagem: string, contexto?: Record<string, unknown>) => {
        notificacoes.push({ mensagem, contexto })
      },
    }
    return { notificacao, notificacoes }
  }

  test('enriquece o aviso de status com nome e e-mail do cliente da OS', async ({ assert }) => {
    const { notificacao, notificacoes } = notificacaoFake()
    const politica = new NotificarClienteSobreOS(notificacao, async (ordemId) =>
      ordemId === 'os-1' ? { nome: 'Maria', email: 'maria@teste.com' } : null
    )

    assert.equal(politica.evento, 'ordem-servico.status-alterado')
    await politica.manipular(
      new StatusDaOrdemAlterado(
        'os-1',
        StatusOS.AGUARDANDO_APROVACAO,
        StatusOS.AGUARDANDO_PAGAMENTO
      )
    )

    assert.lengthOf(notificacoes, 1)
    assert.equal(notificacoes[0].mensagem, AVISOS_DE_STATUS[StatusOS.AGUARDANDO_PAGAMENTO])
    assert.equal(notificacoes[0].contexto?.destinatarioEmail, 'maria@teste.com')
    assert.equal(notificacoes[0].contexto?.destinatarioNome, 'Maria')
  })

  test('abertura da OS avisa o cliente; sem resolvedor, segue sem destinatário', async ({
    assert,
  }) => {
    const { notificacao, notificacoes } = notificacaoFake()
    const politica = new NotificarAberturaDaOS(notificacao)

    assert.equal(politica.evento, 'ordem-servico.aberta')
    await politica.manipular(new OrdemServicoAberta('os-1', 'c-1', 'v-1'))

    assert.equal(notificacoes[0].mensagem, AVISOS_DE_STATUS[StatusOS.RECEBIDA])
    assert.isUndefined(notificacoes[0].contexto?.destinatarioEmail)
  })

  test('há um aviso para cada status da OS', ({ assert }) => {
    for (const status of Object.values(StatusOS)) {
      assert.isString(AVISOS_DE_STATUS[status])
    }
  })
})
