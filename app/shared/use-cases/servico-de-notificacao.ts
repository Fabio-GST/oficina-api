/**
 * Dados que orientam a entrega da notificação. `destinatarioEmail`/
 * `destinatarioNome` são usados pelos adaptadores com canal real (e-mail);
 * demais chaves são contexto livre para rastreio/log.
 */
export interface ContextoNotificacao extends Record<string, unknown> {
  destinatarioEmail?: string | null
  destinatarioNome?: string | null
}

/**
 * Porta de notificação. Abstrai o envio de avisos ao cliente, acionado por
 * Políticas a cada mudança de status da OS. As implementações concretas vivem
 * na infraestrutura (log e e-mail/SMTP; selecionadas por configuração).
 */
export interface ServicoDeNotificacao {
  notificarCliente(mensagem: string, contexto?: ContextoNotificacao): Promise<void>
}
