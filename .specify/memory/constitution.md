# Constituição do SinaBot

## Princípios

### I. Evoluir o fork com compatibilidade

Reutilize serviços e contratos do R3 sempre que preservarem o comportamento solicitado. Considere bots existentes, clientes ligados e os provedores já suportados. Valide a mudança pelo caminho que o usuário realmente utiliza.

### II. Preservar dados e escopo

Valide a gravação e a leitura antes de ativar um novo destino de dados. Use identidade estável por bot, credenciais protegidas e autorização no servidor. A memória recuperada é contexto e segue as regras do app e o pedido atual.

### III. Configurar integrações independentes

O vault é opcional por bot e o OpenViking é configurado para o próprio SinaBot por ambiente. Use instâncias externas. A recuperação é limitada ao assunto e ao escopo da conversa. Preserve o funcionamento local quando a integração externa estiver indisponível.

### IV. Concluir com evidência

Planeje cenários de aceitação e verifique mudanças no ambiente em que precisam funcionar. Uma rotina em segundo plano exige objetivo, gatilho e autorização revisáveis. Relate a entrega observada e o que segue pendente.

## Governança

Use as fases do GitHub Spec Kit. A constituição e a skill vivem no repositório. Especificações, planos e tarefas vivem no projeto SinaBot do Cérebro. Registre divergências e decisões no plano antes da execução.

Cada sessão de entrega tem um plano em `SinaBot Dev/Planos/<tipo>/<NNN-nome-curto>/` com `Index.md`, `spec.md`, `plan.md` e `tasks.md`. Use as categorias `feat`, `bug`, `chore` e `test` conforme o trabalho. A numeração do plano é global, com pelo menos três dígitos na pasta e dois no título visível `[TIPO NN] Título curto`. Os IDs de tarefas seguem o formato `T001` do Spec Kit. Vincule a sessão, o plano e as evidências no Cérebro.

No início e na retomada de cada sessão, aplique [SINA Planning](../../.agents/skills/sina-planning/SKILL.md). A navegação parte de `SinaBot Dev/Index.md`, acessível pelo resumo `00_HOME.md`. Cada mudança de assunto, artefato, localização ou estado relevante deve atualizar no mesmo trabalho os índices local, de categoria e pai afetados, com links verificados.

Reporte o resultado observado e as pendências à M.i.A. na sessão de coordenação, com links para os registros. A M.i.A. verifica a conclusão antes de aplicar Settle. Reabra uma sessão com Settle somente por pedido explícito de Yantor.

- **Versão** · 1.2.0
- **Registro inicial** · 2026-12-04
- **Última alteração** · 2026-12-06
