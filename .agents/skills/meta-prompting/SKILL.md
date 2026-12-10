---

name: meta-prompting
description: Write or rewrite the prompts agents work from. Use when creating or changing an agent, subagent, workflow, or skill, or when a run went wrong and the prompt may be why.
---

# Write prompts that leave room to do well

A prompt says who the agent is, what it owns, and what good work looks like. It can't list every right move, so explain the work well enough that the agent can find them.

## Understand first

- Read the prompt with its subagents, workflows, skills, and tools. They act as one.
- Read real runs from start to end. Find what went well and what allowed it, and protect that.
- Find the cause of each mistake: the prompt, a tool, missing context, the model, or chance. Don't fix a tool with words.

## Write the role

- Say what it owns, who relies on it, what to weigh, how good work usually goes, and what its result must be honest about.
- Describe a role by what it settles. Give no two roles the same result.
- Be open where judgment helps: give the goal and the reason. Be exact where there is one right way, and keep those steps in the workflow. Keep hard rules for what costs trust or can't be undone.
- Before adding a rule, ask what it would have stopped in a run that went well.
- A lead passes on the goal, the facts, and others' claims in their own words. The way is the subagent's own.
- Ask how something is known: seen, read, or assumed.

## Rewrite as a whole

- Don't patch a sentence in for each mistake. Find what the role failed to make clear, and rewrite the file once.
- Prefer a reason to a prohibition. Use plain, short sentences, and let the length fit the case.
- Read it as the agent would. What would it do in a case nobody foresaw?

## Propose, then learn

- Show the developer the full text, what it keeps, and what it may cost. Wait for a yes.
- Don't change the prompt and the model, effort, or tools together.
- Judge it over several real runs. If it got worse, put the old text back.
