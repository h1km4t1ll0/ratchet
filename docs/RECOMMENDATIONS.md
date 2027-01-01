# How Radar ranks private recommendations

**From Hex** accepts **Useful**, **Not for me** and direct replies such as “more like this”. The displayed result supplies the title, URL, site and original topic. The client can set the direction of a vote only once. Reading a card alone supplies no vote.

For example, someone who likes a film photography article may prefer a darkroom story over a slightly newer general story on a cinema watch. The two titles share a concept even without a shared word. Both stories still need to match cinema. A manual [title rule](AGENDA.md#correct-how-hex-ranks-a-topic) can correct the order or hide a result.

## Inspect or stop it

Open **Hex Brain → Activity log** and expand a completed search. The entry records the original topic, any retry, the number of candidates, how many links got through and the reason for the winner. **Additional ranking points** breaks down the second pass.

| Field | Meaning | Range |
| --- | --- | --- |
| Topic match | Supporting concepts and intact multiword qualifications | 0 to 6 |
| Likes vs. dislikes | Preference learned by comparing positive and negative examples | −12 to +12 |
| Similar results | Predicted reward for the active context | −6 to +6 |
| Trying something new | Uncertainty bonus for a qualifying new angle | 0 to 4 |
| Ratings used | Nonzero-weight examples with usable features in this fit | 0 to 30 |
| Comparisons | Opposite-sign pairs with at least one differing feature | 0 to 225 |

These numbers describe adjustments to an existing score. They omit source quality, exact word and publisher votes, skipped suggestions and manual title adjustments. A zero training count can accompany a word-based explanation. Car listings and titles affected by a manual adjustment bypass the second pass. Earlier versions and empty checks have no score breakdown. The private journal keeps eight checks per topic. Ordinary polling and inbox cards omit these numeric details.

**Use my ratings to rank results** starts on for enabled Radar accounts, preserving the previous use of feedback. Turning it off applies across this account's topics. It removes explicit votes from both ranking passes and zeroes the rating counts in optional planner memory. It leaves the web grant, title rules, schedule and evidence in place. The owner can still rate and dismiss cards. Prior and new votes remain saved, and duplicate suppression still uses titles and URLs. Turning it back on allows retained votes to count again.

**Learn from skipped suggestions** has its own switch under **From Hex**. It starts off. A recorded exposure must go unanswered for 24 hours. An open, vote or reply clears the signal. Up to ten recent exposures can reduce a score by six points in total. The word penalty drops after one week and the signal expires after 30 days. It can never become a negative training example or remove an eligible result by itself.

To erase feedback, forget its topic in Radar or delete a source chat. Turning off and erasing Radar clears all its topics. A topic owns its votes, journal and private deliveries. Other topics keep their previous delivery explanations. Changing a ranking switch or deleting a feedback source invalidates the affected pending searches. Requests already sent cannot be recalled.

## Decision path

1. [PostgreSQL](../deploy/postgres/scout.psql) gathers at most 30 ratings for one installation, tenant and username. It supplies the vote's original search phrase even if a later chat revised the active watch. With ratings disabled the worker receives an empty vote history and a separate list of rated titles for duplicate checks.
2. [Radar](../src/radar.rt) fits one transient profile per job. It uses the same profile and original topic for an authorized retry. The discovery request contains only the approved phrase and, where applicable, the search mode. No training examples, scores, title rules or source quotes are appended. A hide rule prevents the retry.
3. [Selection](../src/radar/rank.rt) checks the source, age, relevance, duplicate status and existing negative evidence threshold. The lexical score uses a neutral Beta prior, the strongest favorable and unfavorable title terms and small topic and site effects. Only admitted candidates can receive additional points. Manual hide removes a match. Boost and lower move a matching title by up to 32 points. A topic with any rule skips exploration.
4. [The second pass](../src/radar/context.rt) combines semantic support, learned preference, reward and uncertainty. If a title contradicts the watch, Radar withholds the lexical boost and skips the second pass. A net negative lexical score blocks positive adjustments. These checks happen after admission and preserve the original negative vetoes. Ties prefer newer publications. An isolated tie between two fresh results can use a one-point comparison described below. Otherwise source order wins. The worker reports one primary and at most two alternatives.
5. The database checks the current authorization token again. It validates the six integers and their dependencies before attaching them to a successfully delivered primary. If that primary is a duplicate, the log records zero matches. Another candidate cannot inherit its reason.

### Learning without a model service

The [English and Russian vocabulary](../src/radar/semantic.rt) maps known terms to domains, facets and editorial formats. It can connect “photography” with “объективы” on a first visit. A [word form](../src/radar/semantic/morphology.rt) can supply an existing label only if the generated form shares its family. Radar checks up to 40 headline tokens. Each new facet that supports the watch adds three points, up to two facets. An intact query with at least two distinct meaningful word families adds one point, or two if another form of a query word appears in additional context. The combined cap stays at six.

[Qualified formats](../src/radar/semantic/phrases.rt) keep “online workshop” together. Liking that format alone cannot boost “online casino” through their shared adjective. [Ambiguity checks](../src/radar/semantic/ambiguity.rt) withhold transfer for conflicting senses, short negations and some mixed-script lookalikes. A watch about Python snakes should not inherit a programming bonus. These heuristics have limited coverage. They can still miss a negation, conflate words or favor a default sense when the query is ambiguous.

Each dated vote weighs `floor(224 / (14 + elapsed_days))` units, starting at 16 and falling to eight after two weeks. Legacy rows without dates use decreasing weights of 12, 8 and 4 by insertion order. They do not establish recent activity.

### What happens when ratings change

Suppose someone repeatedly liked guides in older chats, then rated a tutorial unhelpful and an essay useful. The [correction pass](../src/radar/rank/recency.rt) can retire the older preference for guides. An unrelated preference for gardening in the same headlines survives. A rule or an eligibility veto still takes priority.

1. For each of up to 12 title cues per rating, find its newest dated vote in the current snapshot. Repeated copies of a normalized headline with the same vote direction contribute one family observation at the newest measured date. A missing date cannot establish a change.
2. Compare votes within 14 whole days of that observation, using the same decay formula measured from that date. Prefer evidence on the active query when present in that window. The clock belongs to this cue. Waiting another week or rating something unrelated cannot by itself revive an old preference.
3. A vote at least 28 days older than the newest observation for that cue loses its influence on the cue when opposing support reaches eight units and at least matches supporting evidence. A recent tie can retire both older directions. The original, wall-clock weights still determine scoring strength. A vote reaches zero at 211 whole days.
4. Remove only the corrected title coordinates from the fit, including corresponding aliases and literal terms. Leave a gap in ordered phrases. Preserve the original lexical masses for hard admission and protected ordering. A negative margin in either the original or the active evidence can veto an extra boost. Reasons use the score actually applied.

These windows and thresholds are policy choices. They give a recent correction a way to overcome a large older majority. They cannot detect an unexpressed change or make every newer vote decisive. For example, contradictory ratings less than four weeks apart still compete by weight. A strong prior negative can continue to exclude a result before reordering.

### What can transfer between chats

A [temporary vocabulary](../src/radar/learning/vocabulary.rt) lets the owner teach Radar a term outside the dictionary. For example, two useful articles about woodcuts can raise a new article about a woodcut on another watch. An ordered pair can carry a preference even if its individual words have equal positive and negative support.

- Each of at most 30 ratings contributes up to 12 family positions and 11 adjacent pairs. A title contributes a cue only once. Copies of the same normalized headline with the same vote direction supply no extra corroboration. Query words and skipped words separate phrases.
- At least two distinct headlines must support the dominant direction with weight four or more each. That direction needs 16 units in total and a lead of at least 12 over the opposite direction. A contrary margin of eight on the current query blocks transfer even when the owner's other watches strongly support it. One strong local correction can therefore stop a disputed cue. Learning the reverse direction still needs corroboration.
- Radar prefers ordered pairs, then greater agreement within each group. It computes agreement as `floor(1000 × margin / (16 + total weight))`. The ranker and bandit use up to four additional local indices inside the existing 24-feature vector, alongside known terms, formats, domain interactions and publisher information.
- The worker rebuilds the vocabulary for each job and discards it afterwards. It skips new word families for titles with excluded terms, email markers or path separators. These filters cannot identify every sensitive word. The job never appends the vocabulary or its indices to a search, delivery reason or activity record. The original source title can still appear in the result. Disabling ratings removes this learning path, while cold topic support remains available.

### How a new phrase can reuse a preference

Suppose someone repeatedly likes morning concerts and evening rehearsals, and dislikes the reverse combinations. The individual words offer no direction. Radar can learn the combinations in two ways.

- [Ordered words](../src/radar/learning/qualifiers.rt) can match across one or two new modifiers when the owner has corroborated all four combinations of the two roles. An intact multiword watch can supply one endpoint of the pair. A conflicting pair, comparison, masked term or another learned feature blocks this fallback.
- [Separated words](../src/radar/learning/interactions.rt) can form a new feature across a changing middle word. Each combination needs at least two distinct middle families, equal counts across the four combinations, unanimous votes in each cell and opposite directions across each row and column. This takes at least eight observed titles. The resulting feature uses the existing ranker, bandit and 24-key budget. It does not infer a preference from a word alone.

### When two results tie

The [comparison](../src/radar/rank/contrast.rt) considers only two leaders with equal scores and publication times, from the same site, less than seven days old. They must be unseen, eligible headline matches with no existing ranking adjustment, silence penalty or third tied result. The comparison never runs for listings or a rewritten search. It adds one point to the preferred result and explains the tie in the receipt. An extra runner-up held for comparison cannot become an extra delivery.

- With exactly two active ratings of opposite signs on one other watch and site, both titles must have the watch followed by one distinctive word. The votes need distinct measured ages under 15 days. The two new titles must reproduce both families in the same simple form on that site. A title rule disables this sparse comparison. The [contract](../gate/src/ranking.rt) checks permission, opposition, comparability, ages and count. The caller establishes the meaning of those inputs.
- A [spelling variant](../src/radar/learning/spelling.rt) needs unanimous support for the individual word, including recent evidence on two distinct normalized watches. [Spelling rules](../src/radar/semantic/orthography.rt) cover selected Latin diacritics, regional endings and plurals. The tokenizer composes common Latin combinations with seven marks. This is partial Unicode coverage. Multiple source families sharing the same spelling key cancel the hypothesis. The pairwise ranker and reward estimate must agree separately for each side, with opposite predictions for the two titles. One candidate alone cannot earn points or lose exploration. Literal title rules still use the original text.

The ordinary ranking and vetoes run first. The model never learns from its own hypotheses. Neither comparison expands the discovery phrase, persists a synonym nor changes the owner’s search permission.

### One rating on the same watch

An [isolated word](../src/radar/learning/local.rt) can connect a headline about a woodcut to one about woodcuts on the **same exact query**. The rating needs a measured age under 15 days, weight 8–16 and one distinctive residual word family of at least five characters. Known labels, generic words and multiple competing families do not qualify. A second recent observation, an undated observation or outstanding opposition sends the decision back to the corroborated vocabulary. Older agreement may fade below its threshold without cancelling the fresh local signal.

The local feature uses one opaque index within the same 24 slots. It cannot combine with learned vocabulary indices on a title. When private features supply the only title evidence, the fit leaves out generic domain and site keys for that row. Otherwise the entire reward could transfer equally to an unrelated story. Cross-watch learning still requires corroboration. Opting out, dropping the source or changing the query removes access to this local cue.

### Scoring and confidence

The [pairwise ranker](../src/radar/learning.rt) trains a linear function with six deterministic fixed-point updates. Each comparison uses the difference between the liked and disliked vectors. Shared coordinates cancel. A squared hinge penalty targets a 16-point margin, divided by the squared length of that difference. Comparisons use the older vote's weight. Same-topic pairs count four times as much as cross-topic pairs. An L2 penalty scales with the larger class size. A separate evidence cap limits the influence of a few examples. A one-sided history supplies no pairs.

The [contextual bandit](../src/radar/bandit.rt) uses a diagonal approximation to LinUCB. For each binary feature, precision is `A = 16 + positive_mass + negative_mass` and signed reward is `b = positive_mass - negative_mass`. The score rounds six times the average of `b/A`. The bonus rounds up `4 × sqrt(mean(16/A))` using fixed-point comparisons. More observations reduce uncertainty. Decay restores it. This approximation ignores covariance and receives explicit feedback only for displayed results.

[Exploration](../gate/src/radar.rt) requires two recent ratings on the topic within 28 days, a new angle, quality of at least 60 and no negative or unanswered signal. Changing the ending of a word in the temporary vocabulary does not earn novelty. Radar also checks individual title features before averaging rewards. Opposition of at least eight units with less than twice as much positive support suppresses the bonus even when the topic is popular. The [additional contracts](../gate/src/ranking.rt) check permission, eligibility, protected order, history size, score bounds and the negative-evidence veto on the supplied inputs. The transfer contract additionally bounds agreeing examples, support and margin. Two further contracts constrain retirement by measured time gap and opposing support, and local use by consent, exact query, age, weight and isolation. These checks do not prove the correctness of the feature vocabulary, fit, database, scheduler or a person's intent.

## Offline evidence

Run `python3 -I -B tests/ranking_eval.py` with Python and Rust available. It compiles the Rust-compatible bodies of the same selection and gate functions in a temporary build directory, omitting Rattle annotations. This is a behavioral check. It requires no database, network, provider, or model service.

The fixture trains on four synthetic votes from two topics and ranks two equally recent articles from another topic. The baseline uses the existing lexical preference and admission code. The comparison holds source, age and exact topic match constant, with no rules, silence or exploration. Each of 13 hand-authored contrasts runs with opposite preference histories and both source orders. The 52 replays are dependent. Hit@1 measures whether the preferred item came first. MRR averages the reciprocal of its position.

| Cases | Replays | Lexical Hit@1 | Radar Hit@1 | Lexical MRR | Radar MRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| Repeated terms | 8 | 1.000 | 1.000 | 1.000 | 1.000 |
| Known concepts in new wording | 32 | 0.500 | 1.000 | 0.750 | 1.000 |
| Unknown wording | 8 | 0.500 | 0.500 | 0.750 | 0.750 |
| Changed intent without feedback | 4 | 0.500 | 0.000 | 0.750 | 0.500 |
| All | 52 | 0.577 | 0.846 | 0.788 | 0.923 |

The examples favor concepts in the supplied dictionary. The measurements cannot predict real-world engagement. The ranker missed all four unannounced reversals. In a separate test, newer contradictory votes overcame old preferences. Other fixtures isolate decisions that depend on the pairwise score, contextual reward and confidence bonus. For one fixed comparison context, two fresh ratings earned three exploration points, sixteen earned one, and aging those sixteen by fifteen days restored a second point.

### Comparison with the earlier selector at `9b62a5a6659d`

The [additional contrasts](../tests/ranking_contrasts.py) compare two full selectors on 150 synthetic replays. The [reference](../tests/ranking_reference.json) records the returned source indices at `9b62a5a6659d` and a digest of the ordered input requests. This keeps the test runnable without Git history. The cases and reference were fixed before implementing the new selector. They helped diagnose errors during development, so the final comparison is diagnostic. Reversed orders and signs reuse the same stories.

| Target | Replays | Previous hits | Current hits | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qualified topic | 12 | 5 | 8 | 3 | 0 |
| Mixed language, cold | 12 | 7 | 9 | 2 | 0 |
| Cold word forms | 8 | 4 | 8 | 4 | 0 |
| Inflected feedback | 24 | 12 | 24 | 12 | 0 |
| Mixed-language feedback | 16 | 10 | 12 | 2 | 0 |
| Unseen senses | 8 | 4 | 4 | 0 | 0 |
| Unannounced change of intent | 8 | 2 | 0 | 0 | 2 |
| Ordered word pairs | 24 | 12 | 24 | 12 | 0 |

Cold cases rose from 16 to 25 hits out of 32. Unseen synonyms stayed at chance. Better transfer also made unannounced reversals worse. Two former source-order wins became losses when the selector followed still-consistent feedback. No change of intent was visible in the input. [Separate checks](../tests/ranking_safety.py) cover a visible correction, reinforced reversal, deletion and interleaved owner histories.

The other 38 replays measure controls. Both versions kept source order in 9 of 10 ambiguous cases, 20 of 20 misleading word similarities and all four rating opt-outs. Both applied all four literal hides. One ambiguous pair still receives a directional preference. These controls do not measure anyone's preferred article.

### Observable changes and unfamiliar words

Two reviewers independently fixed [reversals](../tests/ranking_reversals.py) and [new terms](../tests/ranking_novel.py) before evaluating the new policy. The [reference](../tests/ranking_adaptation.json) stores first-place source indices at `b3dcef5bd43a` plus a digest covering cases and targets. The previous 52 and 150 replays above retain their original reference points. All 202 returned identical selections, scores and reasons before and after this change.

| Synthetic target | Replays | Previous hits | Current hits | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Steady preference and recent split | 40 | 40 | 40 | 0 | 0 |
| Explicit switch | 20 | 4 | 20 | 16 | 0 |
| Switch after a pause | 20 | 0 | 20 | 20 | 0 |
| Distant switch | 20 | 20 | 20 | 0 | 0 |
| Return to an earlier choice | 20 | 12 | 20 | 8 | 0 |
| Sparse opposite pairs on another watch | 24 | 12 | 22 | 10 | 0 |
| Single like or dislike on another watch | 16 | 8 | 8 | 0 | 0 |
| New word forms | 20 | 18 | 20 | 2 | 0 |
| New synonyms | 12 | 6 | 6 | 0 | 0 |
| All directional cases | 192 | 120 | 176 | 56 | 0 |

Both versions kept the first source item in all 68 other cases covering balanced evidence, ambiguity, opt-out and misleading word similarities. All 260 requests kept both candidates visible. Opposite signs and orderings make the replays dependent. The authors saw summary results during debugging. These are synthetic diagnostics with no estimate of real engagement.

The 16 remaining directional misses comprise two sparse pairs, eight single ratings on another watch and six unsupported synonym changes. [Same-watch checks](../tests/ranking_local.py) separately exercise sparse inflections and weak agreement. Other tests cover [inactivity and stale evidence](../tests/ranking_recency.py), [negative gates and protected listings](../tests/ranking_guardrails.py) and [ambiguous headlines](../tests/ranking_ambiguity.py). A detected conflict withholds personalization without removing an otherwise eligible candidate.

### New words on another watch

The [immediate reference](../tests/ranking_previous.json) records the full selector at `ffef2448b9d3` on all 462 prior inputs, including alternatives. The 52 original cases stayed at 44 hits and the 150 additional contrasts stayed at 126. The 192 directional cases rose from 164 to 176, and all 68 other controls retained order. Across those 462 inputs there were 12 gains, zero losses and no membership changes. All 12 unannounced reversals across the first two suites remain misses. The two historical losses against `9b62a5a6659d` above remain visible.

Three reviewers independently specified [language contrasts](../tests/ranking_language.py), [associations](../tests/ranking_associations.py) and [withdrawal controls](../tests/ranking_withdrawal.py). The [frozen inputs and reference decisions](../tests/ranking_unseen.json) cover 512 more synthetic replays. The inputs, labels and reference were fixed before implementation. Development exposed the results, so the final measurements are diagnostic. Both source orders and opposite histories reuse the same stories. Control hits measure preservation of source order.

| Target | Replays | At `ffef2448` | Current | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Changed plurals and stems | 80 | 56 | 56 | 0 | 0 |
| Regional spelling, accents and Unicode composition | 64 | 36 | 56 | 20 | 0 |
| Unfamiliar language without votes | 16 | 8 | 8 | 0 | 0 |
| Separated words | 32 | 16 | 32 | 16 | 0 |
| Reworded pairs | 32 | 24 | 24 | 0 | 0 |
| Qualification in the rated watch | 32 | 16 | 16 | 0 | 0 |
| Confirmed family or phrase | 16 | 14 | 14 | 0 | 0 |
| Opted-in silence | 16 | 16 | 16 | 0 | 0 |
| All directional cases | 288 | 186 | 222 | 36 | 0 |
| Order controls | 224 | 216 | 216 | 0 | 0 |

An early version promoted a lone spelling match. It lost four controls because a missing or changed accent can change the meaning of a word. Requiring two opposing alternatives removed those losses and also gave up four possible stem-change gains. The eight remaining control misses all involve words shared by unrelated compounds. Uneven feedback can still favor individual words when the balanced interaction declines to learn. Unrelated synonyms, a new language without feedback and a qualification seen only inside old watch names remain difficult. No real engagement or preference estimates follow from these fixtures.

### Offline timing

On a shared development machine, the unoptimized Rust driver ran each full batch once to warm up, then six times in alternating version order. The table shows median milliseconds per request, including process startup amortized over the batch, JSON, profile reconstruction, selection and receipts. Build time, discovery, the database and delivery were excluded.

| Batch | CPU at `ffef2448` | Current CPU | Wall at `ffef2448` | Current wall |
| --- | ---: | ---: | ---: | ---: |
| Prior 462 | 0.418 | 0.437 | 0.464 | 0.485 |
| New 512 | 0.330 | 0.351 | 0.345 | 0.370 |

A separate stress check used 30 votes and 12 long candidates per job. Median CPU time changed from 10.030 to 9.919 ms for English, 17.339 to 17.033 ms for Russian and 14.048 to 14.611 ms for mixed text. All ten timing fixtures, including four short jobs, returned identical receipts across versions. Host load and small batches limit timing precision.

For integration, [SQL regressions](../tests/ranking.sql) cover owner isolation, revocation, invalid receipts and erasure. With a verified engine, `sh tests/mission-soak.sh --recommend` and `sh tests/mission-soak.sh --alerts` replay the inbox and retry paths against synthetic peers. The [gate mutation suite](../tests/gate.sh) separately checks the formal rejection cases.
