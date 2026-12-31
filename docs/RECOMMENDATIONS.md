# How Radar ranks private recommendations

**From Hex** accepts **Useful**, **Not for me** and direct replies such as “more like this”. The displayed result supplies the title, URL, site and original topic. The client can set the direction of a vote only once. Reading a card alone supplies no vote.

For example, someone who likes a film photography article may prefer a darkroom story over a slightly newer general story on a cinema watch. The two titles share a concept even without a shared word. Both stories still need to match cinema. A manual [title rule](AGENDA.md#correct-how-hex-ranks-a-topic) can correct the order or hide a result.

## Inspect or stop it

Open **Hex Brain → Activity log** and expand a completed search. The entry records the original topic, any retry, the number of candidates, how many links got through and the reason for the winner. **Additional ranking points** breaks down the second pass.

| Field | Meaning | Range |
| --- | --- | --- |
| Topic match | Extra concepts in the title that support the query | 0 to 6 |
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
4. [The second pass](../src/radar/context.rt) combines semantic support, learned preference, reward and uncertainty. When the lexical negative score exceeds the positive score, it suppresses positive adjustments. Ties prefer newer publications and then the original source order. The worker reports one primary and at most two alternatives.
5. The database checks the current authorization token again. It validates the six integers and their dependencies before attaching them to a successfully delivered primary. If that primary is a duplicate, the log records zero matches. Another candidate cannot inherit its reason.

### Learning without a model service

The [English and Russian vocabulary](../src/radar/semantic.rt) maps known terms to domains, facets and editorial formats. Examples include lens and optics, and guide and tutorial. A sparse vector combines those labels with domain interactions, a limited number of known words and a validated publisher when useful. Up to two distinct new facets supporting the query contribute three points each, including on a first visit. The vocabulary cannot interpret arbitrary language. Unknown phrases can still benefit from exact term matches.

Each dated vote weighs `floor(224 / (14 + elapsed_days))` units, starting at 16 and falling to eight after two weeks. Legacy rows without dates use decreasing weights of 12, 8 and 4 by insertion order. They do not establish recent activity.

The [pairwise ranker](../src/radar/learning.rt) trains a linear function with six deterministic fixed-point updates. Each comparison uses the difference between the liked and disliked vectors. Shared coordinates cancel. A squared hinge penalty targets a 16-point margin, divided by the squared length of that difference. Comparisons use the older vote's weight. Same-topic pairs count four times as much as cross-topic pairs. An L2 penalty scales with the larger class size. A separate evidence cap limits the influence of a few examples. A one-sided history supplies no pairs.

The [contextual bandit](../src/radar/bandit.rt) uses a diagonal approximation to LinUCB. For each binary feature, precision is `A = 16 + positive_mass + negative_mass` and signed reward is `b = positive_mass - negative_mass`. The score rounds six times the average of `b/A`. The bonus rounds up `4 × sqrt(mean(16/A))` using fixed-point comparisons. More observations reduce uncertainty. Decay restores it. This approximation ignores covariance and receives explicit feedback only for displayed results.

[Exploration](../gate/src/radar.rt) requires two recent ratings on the topic within 28 days, a new angle, quality of at least 60 and no negative or unanswered signal. The [additional contracts](../gate/src/ranking.rt) check permission, eligibility, protected order, history size, score bounds and the negative-evidence veto on the supplied inputs. They do not prove the correctness of the feature vocabulary, fit, database, scheduler or a person's intent.

## Offline evidence

Run `python3 tests/ranking_eval.py` with Python and Rust available. It compiles the Rust-compatible bodies of the same selection and gate functions in a temporary build directory, omitting Rattle annotations. This is a behavioral check. It requires no database, network, provider, or model service.

The fixture trains on four synthetic votes from two topics and ranks two equally recent articles from another topic. The baseline uses the existing lexical preference and admission code. The comparison holds source, age and exact topic match constant, with no rules, silence or exploration. Each of 13 hand-authored contrasts runs with opposite preference histories and both source orders. The 52 replays are dependent. Hit@1 measures whether the preferred item came first. MRR averages the reciprocal of its position.

| Cases | Replays | Lexical Hit@1 | Radar Hit@1 | Lexical MRR | Radar MRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| Repeated terms | 8 | 1.000 | 1.000 | 1.000 | 1.000 |
| Known concepts in new wording | 32 | 0.500 | 1.000 | 0.750 | 1.000 |
| Unknown wording | 8 | 0.500 | 0.500 | 0.750 | 0.750 |
| Changed intent without feedback | 4 | 0.500 | 0.000 | 0.750 | 0.500 |
| All | 52 | 0.577 | 0.846 | 0.788 | 0.923 |

The examples favor concepts in the supplied dictionary. The measurements cannot predict real-world engagement. The ranker missed all four unannounced reversals. In a separate test, newer contradictory votes overcame old preferences. Other fixtures isolate decisions that depend on the pairwise score, contextual reward and confidence bonus. For one fixed comparison context, two fresh ratings earned three exploration points, sixteen earned one, and aging those sixteen by fifteen days restored a second point.

For integration, [SQL regressions](../tests/ranking.sql) cover owner isolation, revocation, invalid receipts and erasure. With a verified engine, `sh tests/mission-soak.sh --recommend` and `sh tests/mission-soak.sh --alerts` replay the inbox and retry paths against synthetic peers. The [gate mutation suite](../tests/gate.sh) separately checks the formal rejection cases.
