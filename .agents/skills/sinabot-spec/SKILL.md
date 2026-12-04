---
name: sinabot-spec
description: Estruture ou retome especificações, planos e tarefas do projeto SinaBot com o GitHub Spec Kit e as notas do Cérebro.
---

# SinaBot Spec

Use o checkout Linux `/home/yantor/Projects/SinaBot` e os comandos `speckit-*` da integração Codex instalada em `.agents/skills/`. Confira `git remote -v` para identificar o fork no ambiente atual.

1. Leia `SinaBot Dev/00_HOME.md` no vault registrado Cérebro e a constituição em `.specify/memory/constitution.md`. Para trabalho existente, leia as decisões e a especificação ativa antes de fazer outra.
2. Mantenha `spec.md`, `plan.md` e `tasks.md` no mesmo diretório em `SinaBot Dev/04_Planos/` no Cérebro. Use `SPECIFY_FEATURE_DIRECTORY` nas ferramentas do Spec Kit ou registre esse diretório em `.specify/feature.json`, que é local. O projeto começa em `SinaBot Dev/04_Planos/001-memoria-autonomia`.
3. Siga o comando oficial adequado à etapa. Use `$speckit-specify` para requisitos e cenários verificáveis, `$speckit-plan` para desenho e riscos, `$speckit-tasks` para tarefas e `$speckit-analyze` para conferir a coerência. Use `$speckit-implement` quando o usuário pedir implementação.
4. Registre o estado e as decisões no Cérebro. Verifique as notas por leitura de volta e use `.specify/scripts/bash/check-prerequisites.sh --json --require-tasks --include-tasks` para confirmar o conjunto antes de implementar.
