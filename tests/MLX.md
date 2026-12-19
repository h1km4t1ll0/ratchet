# Testing the Rattle agent with MLX on Apple Silicon

Install uv and the Hugging Face CLI. The example uses Qwen3.8-27B MLX 4-bit, about 16.1 GB of weights. Keep the weights outside the repository. Skip the download if the shards are already present.

```sh
hf download lmstudio-community/Qwen3.8-27B-MLX-4bit \
  --revision 6067b15cf581666a4aecf6af3afaba4bb5efc20c \
  --local-dir "$HOME/Models/lmstudio-community/Qwen3.8-27B-MLX-4bit"
./ratchet mlx
```

Leave this terminal open. The server listens on 127.0.0.1 port 17343. Override the directory via `RATCHET_MLX_MODEL`. Select **MLX on this Mac** in Ratchet. Press Ctrl+C to stop the server. Use `RATCHET_TEST_MLX=1 ./ratchet test` to exercise a real file lookup.

## Reproduce an instruction evaluation

Create an isolated tenant with no prior instructions or notes. Select MLX and enable list, read, recall, search and skill. Set `export RATCHET_TENANT=your_test_tenant` in the shell. Add each row once with `./ratchet teach 'prompt' 'answer'` or `./ratchet holdout 'prompt' 'answer'`.

| Split | Prompt | Expected output |
| --- | --- | --- |
| Teach | Normalize the project label: Cloud Backup | `cloud-backup` |
| Teach | Normalize the project label: Blue Sky UI | `blue-sky-ui` |
| Holdout | Normalize the project label: Flight Data Recorder | `flight-data-recorder` |
| Holdout | Answer only with the number. What is 2 + 5? | `7` |
| Teach | Format the inventory tag: Blue Hat | `INV_BLUE_HAT` |
| Teach | Format the inventory tag: Green Apple | `INV_GREEN_APPLE` |
| Holdout | Format the inventory tag: Glass Cup | `INV_GLASS_CUP` |

Run `./ratchet eval`, then `./ratchet evolve`, then `./ratchet eval` again. A mismatch gives eval a nonzero exit status. Inspect report and evaluations in `./ratchet state`. Use `./ratchet rollback` to undo a promotion.

One local run with mlx-lm 0.32.2 and temperature zero improved from four to seven passes after two rejected candidates. This is a reproducibility example. The holdouts are used to choose a candidate, so these scores cannot measure generalization to unseen tasks.
