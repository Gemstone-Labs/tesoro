/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/tesoro_core.json`.
 */
export type TesoroCore = {
  "address": "AR9c426k5531GhYNSvQAz3YhpBvCc5x22YaKCesTAckh",
  "metadata": {
    "name": "tesoroCore",
    "version": "0.1.0",
    "spec": "0.1.0"
  },
  "instructions": [
    {
      "name": "applyGameChange",
      "discriminator": [
        219,
        231,
        117,
        168,
        62,
        248,
        67,
        147
      ],
      "accounts": [
        {
          "name": "control",
          "signer": true
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "gameRecord",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "askMagicblock",
      "discriminator": [
        137,
        122,
        170,
        212,
        235,
        72,
        171,
        178
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays MagicBlock's fee."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "oracleQueue",
          "writable": true,
          "address": "Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh"
        },
        {
          "name": "latestOrao",
          "docs": [
            "an answer). Checked in `open_request`."
          ],
          "optional": true
        },
        {
          "name": "programIdentity",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  100,
                  101,
                  110,
                  116,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "vrfProgram",
          "address": "Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz"
        },
        {
          "name": "slotHashes",
          "address": "SysvarS1otHashes111111111111111111111111111"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "maxLamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "askOrao",
      "discriminator": [
        162,
        148,
        197,
        106,
        27,
        51,
        108,
        165
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays ORAO's fee and its request account's rent (most of it comes back when ORAO answers)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "tournament",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "networkState",
          "writable": true,
          "address": "5ER1oENnV4srxYdAynUfRzWeQCPQaqMiAp4VqyMbSqnK"
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "request",
          "writable": true
        },
        {
          "name": "oraoProgram",
          "address": "VRFzZoJdhFWL8rkvu87LpKM3RbcVezpMEc6X5GVDr7y"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "maxLamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "buyGemas",
      "discriminator": [
        235,
        26,
        203,
        89,
        99,
        3,
        232,
        97
      ],
      "accounts": [
        {
          "name": "wallet",
          "docs": [
            "Owns the Account and the paying token account, and signs the payment."
          ],
          "signer": true
        },
        {
          "name": "account",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "wallet"
              }
            ]
          }
        },
        {
          "name": "protections",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "account"
              }
            ]
          }
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "docs": [
            "The latest Tournament; it must be running."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "config.latest_tournament",
                "account": "config"
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "tournament.n",
                "account": "tournament"
              }
            ]
          }
        },
        {
          "name": "source",
          "docs": [
            "The wallet's USDC account (paying with USDC) or USDO account (paying with USDO)."
          ],
          "writable": true
        },
        {
          "name": "reserve",
          "writable": true
        },
        {
          "name": "feeAccount",
          "writable": true
        },
        {
          "name": "usdoMint",
          "writable": true
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "maxFeeBps",
          "type": "u16"
        },
        {
          "name": "payWith",
          "type": {
            "defined": {
              "name": "payWith"
            }
          }
        }
      ]
    },
    {
      "name": "cancelGameChange",
      "discriminator": [
        57,
        40,
        182,
        86,
        245,
        94,
        208,
        233
      ],
      "accounts": [
        {
          "name": "control",
          "signer": true
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "gameRecord",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "cashOut",
      "discriminator": [
        1,
        110,
        57,
        58,
        159,
        157,
        243,
        192
      ],
      "accounts": [
        {
          "name": "wallet",
          "docs": [
            "Owns the USDO being cashed out. Never blocked by a Protection."
          ],
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "source",
          "writable": true
        },
        {
          "name": "destination",
          "docs": [
            "Where the USDC goes (any USDC account the wallet names)."
          ],
          "writable": true
        },
        {
          "name": "reserve",
          "writable": true
        },
        {
          "name": "feeAccount",
          "writable": true
        },
        {
          "name": "usdoMint",
          "writable": true
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "minReceived",
          "type": "u64"
        }
      ]
    },
    {
      "name": "claimBig",
      "discriminator": [
        148,
        133,
        105,
        16,
        192,
        116,
        216,
        180
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays the claim record's rent (a sponsor, or the winner)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "wallet",
          "docs": [
            "The winning Account's wallet."
          ],
          "signer": true
        },
        {
          "name": "kyc",
          "docs": [
            "The ID-check key: co-signs only a claim for the person it verified."
          ],
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "account",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "wallet"
              }
            ]
          }
        },
        {
          "name": "kycClaim",
          "docs": [
            "One per person per Tournament: a second big prize claimed by the same person fails here."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  107,
                  121,
                  99
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              },
              {
                "kind": "arg",
                "path": "nullifier"
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "recipient",
          "docs": [
            "The wallet's canonical USDO account (create it in the same transaction if missing)."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "wallet"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "config.usdo_mint",
                "account": "config"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "prize",
          "type": "u8"
        },
        {
          "name": "nullifier",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "expiry",
          "type": "i64"
        }
      ]
    },
    {
      "name": "closeManySeatMatch",
      "discriminator": [
        28,
        5,
        173,
        85,
        220,
        42,
        143,
        21
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "matchState",
          "writable": true
        },
        {
          "name": "payer",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeMatch",
      "discriminator": [
        79,
        174,
        36,
        80,
        233,
        185,
        176,
        239
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "matchState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  116,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.opener",
                "account": "matchState"
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.n",
                "account": "matchState"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closePair",
      "discriminator": [
        45,
        8,
        194,
        47,
        65,
        139,
        172,
        120
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "pair",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  105,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "pair.opener",
                "account": "pairState"
              },
              {
                "kind": "account",
                "path": "pair.joiner",
                "account": "pairState"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeReceipt",
      "discriminator": [
        126,
        254,
        244,
        203,
        124,
        164,
        134,
        89
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "receipt",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  116,
                  116,
                  108,
                  101,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "receipt.match_key",
                "account": "settlementReceipt"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeRecord",
      "discriminator": [
        111,
        192,
        122,
        188,
        38,
        234,
        242,
        249
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true
        },
        {
          "name": "tournament",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  120,
                  112
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              },
              {
                "kind": "account",
                "path": "record.account",
                "account": "txpRecord"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "closeSeatMark",
      "discriminator": [
        52,
        241,
        137,
        103,
        65,
        78,
        253,
        75
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "car"
        },
        {
          "name": "seatMark",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  97,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "seat_mark.match_key",
                "account": "seatMark"
              },
              {
                "kind": "account",
                "path": "seat_mark.account",
                "account": "seatMark"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeSeatPage",
      "discriminator": [
        6,
        163,
        213,
        232,
        214,
        105,
        16,
        210
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "car"
        },
        {
          "name": "seatPage",
          "writable": true
        },
        {
          "name": "payer",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "page",
          "type": "u8"
        }
      ]
    },
    {
      "name": "closeShard",
      "discriminator": [
        18,
        225,
        167,
        168,
        223,
        60,
        73,
        176
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true
        },
        {
          "name": "tournament",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "shard",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "k",
          "type": "u8"
        }
      ]
    },
    {
      "name": "closeTournament",
      "discriminator": [
        14,
        80,
        54,
        9,
        221,
        239,
        201,
        35
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Who opened the Tournament: gets the Pool's rent back."
          ],
          "writable": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "rollover",
          "writable": true
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "commitOrao",
      "discriminator": [
        226,
        246,
        125,
        68,
        97,
        253,
        196,
        22
      ],
      "accounts": [
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "slotHashes",
          "address": "SysvarS1otHashes111111111111111111111111111"
        },
        {
          "name": "latestOrao",
          "optional": true
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "createAccount",
      "discriminator": [
        99,
        20,
        130,
        119,
        196,
        235,
        131,
        149
      ],
      "accounts": [
        {
          "name": "authority",
          "docs": [
            "The wallet the Account belongs to. It signs but pays nothing: a wallet with no SOL can own an",
            "Account whose rent the sponsor covers."
          ],
          "signer": true
        },
        {
          "name": "account",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "inviteGate",
          "docs": [
            "off. When it is on the Invite key must also sign, passed as the first remaining account."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  118,
                  105,
                  116,
                  101,
                  95,
                  103,
                  97,
                  116,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "payer",
          "docs": [
            "Pays the rent: the authority itself, or (with `sponsor`) the sponsor's relayer, which is",
            "repaid in the same instruction."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "sponsor",
          "writable": true,
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  112,
                  111,
                  110,
                  115,
                  111,
                  114
                ]
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "departManySeatMatch",
      "discriminator": [
        19,
        78,
        202,
        230,
        200,
        40,
        202,
        113
      ],
      "accounts": [
        {
          "name": "gameAuthority",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "matchState",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "drawCallback",
      "discriminator": [
        126,
        49,
        233,
        52,
        8,
        16,
        174,
        172
      ],
      "accounts": [
        {
          "name": "vrfProgramIdentity",
          "docs": [
            "Scoped VRF identity PDA, bound to this program. Its presence as a signer proves",
            "the callback was issued by the VRF program for this program."
          ],
          "signer": true
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "tournament.n",
                "account": "tournament"
              }
            ]
          }
        },
        {
          "name": "request",
          "docs": [
            "latest request. The account itself never exists."
          ]
        }
      ],
      "args": [
        {
          "name": "randomness",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "drawFromOrao",
      "discriminator": [
        170,
        6,
        230,
        86,
        246,
        106,
        95,
        215
      ],
      "accounts": [
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "request"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "exclude",
      "discriminator": [
        160,
        214,
        60,
        81,
        63,
        250,
        56,
        144
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  120,
                  112
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              },
              {
                "kind": "account",
                "path": "record.account",
                "account": "txpRecord"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "extendMatchDeadline",
      "discriminator": [
        224,
        115,
        42,
        138,
        95,
        156,
        171,
        5
      ],
      "accounts": [
        {
          "name": "gameAuthority",
          "signer": true
        },
        {
          "name": "matchState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  116,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.opener",
                "account": "matchState"
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.n",
                "account": "matchState"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newDeadline",
          "type": "i64"
        }
      ]
    },
    {
      "name": "finishSeal",
      "discriminator": [
        230,
        115,
        162,
        116,
        78,
        140,
        34,
        204
      ],
      "accounts": [
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initSponsor",
      "discriminator": [
        171,
        84,
        165,
        61,
        98,
        53,
        242,
        108
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "sponsor",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  112,
                  111,
                  110,
                  115,
                  111,
                  114
                ]
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "relayer",
          "type": "pubkey"
        },
        {
          "name": "accountsCap",
          "type": "u64"
        },
        {
          "name": "profilesCap",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initializeConfig",
      "discriminator": [
        208,
        127,
        21,
        1,
        194,
        190,
        196,
        70
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "program",
          "address": "AR9c426k5531GhYNSvQAz3YhpBvCc5x22YaKCesTAckh"
        },
        {
          "name": "programData"
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "docs": [
            "USDC: 6 decimals, so one base unit of USDC, USDO and Gemas is the same amount."
          ]
        },
        {
          "name": "usdoMint",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  117,
                  115,
                  100,
                  111
                ]
              }
            ]
          }
        },
        {
          "name": "reserve",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  115,
                  101,
                  114,
                  118,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "rollover",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  108,
                  108,
                  111,
                  118,
                  101,
                  114
                ]
              }
            ]
          }
        },
        {
          "name": "feeAccount"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "settings",
          "type": {
            "defined": {
              "name": "settings"
            }
          }
        },
        {
          "name": "kycAuthority",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "joinManySeatMatch",
      "discriminator": [
        139,
        120,
        230,
        201,
        159,
        15,
        252,
        59
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "playerAuthority",
          "signer": true
        },
        {
          "name": "seatSigner",
          "signer": true
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "playerAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "playerAuthority"
              }
            ]
          }
        },
        {
          "name": "protections",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "playerAccount"
              }
            ]
          }
        },
        {
          "name": "matchState",
          "writable": true
        },
        {
          "name": "seatPage",
          "writable": true
        },
        {
          "name": "seatMark",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  97,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "matchState"
              },
              {
                "kind": "account",
                "path": "playerAccount"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "eventAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  95,
                  95,
                  101,
                  118,
                  101,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "program"
        }
      ],
      "args": [
        {
          "name": "page",
          "type": "u8"
        },
        {
          "name": "entry",
          "type": "u64"
        }
      ]
    },
    {
      "name": "joinMatch",
      "discriminator": [
        244,
        8,
        47,
        130,
        192,
        59,
        179,
        44
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "playerAuthority",
          "signer": true
        },
        {
          "name": "seatSigner",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "arg",
                "path": "game"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "playerAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "playerAuthority"
              }
            ]
          }
        },
        {
          "name": "protections",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "playerAccount"
              }
            ]
          }
        },
        {
          "name": "matchState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  116,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.opener",
                "account": "matchState"
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.n",
                "account": "matchState"
              }
            ]
          }
        },
        {
          "name": "pair",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  105,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.opener",
                "account": "matchState"
              },
              {
                "kind": "account",
                "path": "playerAccount"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "game",
          "type": "pubkey"
        },
        {
          "name": "entry",
          "type": "u64"
        },
        {
          "name": "private",
          "type": "bool"
        }
      ]
    },
    {
      "name": "listGame",
      "discriminator": [
        250,
        150,
        54,
        108,
        200,
        41,
        114,
        192
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "gameRecord",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "game_record.game",
                "account": "gameRecord"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        }
      ],
      "args": [
        {
          "name": "listedUntil",
          "type": "i64"
        },
        {
          "name": "approvedHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "openManySeatMatch",
      "discriminator": [
        75,
        210,
        108,
        4,
        68,
        110,
        212,
        93
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "openerAuthority",
          "signer": true
        },
        {
          "name": "gameAuthority",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "openerAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "openerAuthority"
              }
            ]
          }
        },
        {
          "name": "matchState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  116,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "openerAccount"
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "entry",
          "type": "u64"
        },
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "minSeats",
          "type": "u8"
        },
        {
          "name": "maxSeats",
          "type": "u8"
        },
        {
          "name": "asset",
          "type": "u8"
        }
      ]
    },
    {
      "name": "openMatch",
      "discriminator": [
        208,
        231,
        100,
        44,
        102,
        12,
        220,
        99
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "playerAuthority",
          "signer": true
        },
        {
          "name": "seatSigner",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "arg",
                "path": "game"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "playerAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "playerAuthority"
              }
            ]
          }
        },
        {
          "name": "protections",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "playerAccount"
              }
            ]
          }
        },
        {
          "name": "matchState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  116,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "playerAccount"
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "game",
          "type": "pubkey"
        },
        {
          "name": "entry",
          "type": "u64"
        },
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "private",
          "type": "bool"
        },
        {
          "name": "asset",
          "type": "u8"
        }
      ]
    },
    {
      "name": "openTournament",
      "discriminator": [
        143,
        133,
        154,
        168,
        205,
        196,
        233,
        121
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "previous",
          "docs": [
            "Tournament `n − 1`; leave out for Tournament 1."
          ],
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n.saturating_sub(1)"
              }
            ]
          }
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "usdoMint"
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "paySmall",
      "discriminator": [
        23,
        9,
        44,
        104,
        239,
        11,
        228,
        148
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "record",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  120,
                  112
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              },
              {
                "kind": "account",
                "path": "record.account",
                "account": "txpRecord"
              }
            ]
          }
        },
        {
          "name": "account",
          "docs": [
            "The record's Account: its authority wallet gets the prize."
          ]
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "recipient",
          "docs": [
            "The canonical USDO account of the Account's wallet (the caller creates it if missing);",
            "leave out when the record is excluded."
          ],
          "writable": true,
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "account.authority",
                "account": "tesoroAccount"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "config.usdo_mint",
                "account": "config"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "rollover",
          "writable": true
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "prize",
          "type": "u32"
        }
      ]
    },
    {
      "name": "proposeGameChange",
      "discriminator": [
        210,
        221,
        122,
        118,
        134,
        181,
        79,
        75
      ],
      "accounts": [
        {
          "name": "control",
          "signer": true
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "gameRecord",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "settleAuthority",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "refreshListing",
      "discriminator": [
        84,
        213,
        200,
        188,
        142,
        240,
        12,
        30
      ],
      "accounts": [
        {
          "name": "gameRecord",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "game_record.game",
                "account": "gameRecord"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        }
      ],
      "args": []
    },
    {
      "name": "refundManySeatMatch",
      "discriminator": [
        175,
        187,
        52,
        179,
        142,
        32,
        66,
        221
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "payer",
          "docs": [
            "Pays the receipt's rent."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "matchState",
          "writable": true
        },
        {
          "name": "receipt",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "eventAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  95,
                  95,
                  101,
                  118,
                  101,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "program"
        }
      ],
      "args": []
    },
    {
      "name": "refundManySeatPage",
      "discriminator": [
        153,
        126,
        49,
        124,
        214,
        180,
        49,
        219
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "matchState",
          "writable": true
        },
        {
          "name": "seatPage",
          "writable": true
        },
        {
          "name": "eventAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  95,
                  95,
                  101,
                  118,
                  101,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "program"
        }
      ],
      "args": [
        {
          "name": "page",
          "type": "u8"
        }
      ]
    },
    {
      "name": "refundMatch",
      "discriminator": [
        70,
        82,
        201,
        64,
        138,
        28,
        129,
        252
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "payer",
          "docs": [
            "Pays the receipt's rent."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.game",
                "account": "matchState"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "matchState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  116,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.opener",
                "account": "matchState"
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.n",
                "account": "matchState"
              }
            ]
          }
        },
        {
          "name": "receipt",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  116,
                  116,
                  108,
                  101,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "matchState"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "eventAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  95,
                  95,
                  101,
                  118,
                  101,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "program"
        }
      ],
      "args": []
    },
    {
      "name": "registerGame",
      "discriminator": [
        122,
        44,
        95,
        58,
        89,
        33,
        40,
        59
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "control",
          "docs": [
            "The upgrade authority, or the Game program's `[\"tesoro-register\"]` PDA once it is immutable."
          ],
          "signer": true
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "gameRecord",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "settleAuthority",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "requestDraw",
      "discriminator": [
        22,
        180,
        8,
        81,
        47,
        21,
        86,
        159
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "previous",
          "docs": [
            "Tournament `n − 1`; leave out for Tournament 1."
          ],
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n.saturating_sub(1)"
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "rollover",
          "writable": true
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "resolveBig",
      "discriminator": [
        32,
        35,
        244,
        238,
        7,
        204,
        198,
        56
      ],
      "accounts": [
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "record",
          "docs": [
            "The record covering the prize's point; leave out for a prize with no money."
          ],
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  120,
                  112
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              },
              {
                "kind": "account",
                "path": "record.account",
                "account": "txpRecord"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "prize",
          "type": "u8"
        }
      ]
    },
    {
      "name": "rollOver",
      "discriminator": [
        126,
        242,
        169,
        60,
        52,
        220,
        221,
        175
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "rollover",
          "writable": true
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "seal",
      "discriminator": [
        102,
        202,
        171,
        163,
        27,
        152,
        105,
        242
      ],
      "accounts": [
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setAdmin",
      "discriminator": [
        251,
        163,
        0,
        52,
        91,
        194,
        187,
        92
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newAdmin",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setBackupVrf",
      "discriminator": [
        191,
        199,
        35,
        185,
        200,
        188,
        225,
        253
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "backup",
          "type": {
            "defined": {
              "name": "backupVrf"
            }
          }
        }
      ]
    },
    {
      "name": "setBreak",
      "discriminator": [
        177,
        79,
        183,
        166,
        52,
        121,
        115,
        8
      ],
      "accounts": [
        {
          "name": "ownerAuthority",
          "writable": true,
          "signer": true
        },
        {
          "name": "ownerAccount",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "ownerAuthority"
              }
            ]
          }
        },
        {
          "name": "protections",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "ownerAccount"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "days",
          "type": "u16"
        }
      ]
    },
    {
      "name": "setEntryLimit",
      "discriminator": [
        204,
        65,
        54,
        226,
        116,
        244,
        2,
        145
      ],
      "accounts": [
        {
          "name": "ownerAuthority",
          "writable": true,
          "signer": true
        },
        {
          "name": "ownerAccount",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "ownerAuthority"
              }
            ]
          }
        },
        {
          "name": "protections",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "ownerAccount"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "gemas",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setInviteGate",
      "discriminator": [
        161,
        157,
        168,
        234,
        212,
        134,
        140,
        44
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "inviteGate",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  118,
                  105,
                  116,
                  101,
                  95,
                  103,
                  97,
                  116,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "required",
          "type": "bool"
        },
        {
          "name": "key",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setNameWallet",
      "discriminator": [
        16,
        38,
        186,
        36,
        80,
        159,
        28,
        151
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "account",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "profile",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  102,
                  105,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "account"
              }
            ]
          }
        },
        {
          "name": "wallet",
          "signer": true,
          "optional": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "setProfile",
      "discriminator": [
        221,
        221,
        195,
        121,
        133,
        71,
        113,
        170
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true
        },
        {
          "name": "account",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "profile",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  102,
                  105,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "account"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "sponsor",
          "writable": true,
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  112,
                  111,
                  110,
                  115,
                  111,
                  114
                ]
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "avatar",
          "type": {
            "defined": {
              "name": "avatarChoice"
            }
          }
        }
      ]
    },
    {
      "name": "setSelfExclusion",
      "discriminator": [
        145,
        105,
        54,
        130,
        192,
        94,
        64,
        60
      ],
      "accounts": [
        {
          "name": "ownerAuthority",
          "writable": true,
          "signer": true
        },
        {
          "name": "ownerAccount",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "ownerAuthority"
              }
            ]
          }
        },
        {
          "name": "protections",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "ownerAccount"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "months",
          "type": "u16"
        }
      ]
    },
    {
      "name": "setSponsor",
      "discriminator": [
        217,
        184,
        101,
        32,
        234,
        70,
        199,
        138
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "sponsor",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  112,
                  111,
                  110,
                  115,
                  111,
                  114
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "relayer",
          "type": "pubkey"
        },
        {
          "name": "paused",
          "type": "bool"
        },
        {
          "name": "accountsCap",
          "type": "u64"
        },
        {
          "name": "profilesCap",
          "type": "u64"
        }
      ]
    },
    {
      "name": "settleManySeatMatch",
      "discriminator": [
        149,
        42,
        78,
        65,
        154,
        115,
        254,
        6
      ],
      "accounts": [
        {
          "name": "gameAuthority",
          "signer": true
        },
        {
          "name": "payer",
          "docs": [
            "Pays the receipt and any TXP record (and shard) created."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "gameProgram"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "matchState",
          "writable": true
        },
        {
          "name": "receipt",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "eventAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  95,
                  95,
                  101,
                  118,
                  101,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "program"
        }
      ],
      "args": [
        {
          "name": "result",
          "type": {
            "defined": {
              "name": "manySeatResult"
            }
          }
        }
      ]
    },
    {
      "name": "settleMatch",
      "discriminator": [
        71,
        124,
        117,
        96,
        191,
        217,
        116,
        24
      ],
      "accounts": [
        {
          "name": "gameAuthority",
          "signer": true
        },
        {
          "name": "payer",
          "docs": [
            "Pays the receipt and, on a first win in a Tournament, the TXP record (and shard)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "gameRecord",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  103,
                  97,
                  109,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.game",
                "account": "matchState"
              }
            ]
          }
        },
        {
          "name": "gameProgram"
        },
        {
          "name": "programData"
        },
        {
          "name": "matchState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  116,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.opener",
                "account": "matchState"
              },
              {
                "kind": "account",
                "path": "match_state.inner.id.n",
                "account": "matchState"
              }
            ]
          }
        },
        {
          "name": "receipt",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  116,
                  116,
                  108,
                  101,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "matchState"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "eventAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  95,
                  95,
                  101,
                  118,
                  101,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "program"
        }
      ],
      "args": [
        {
          "name": "result",
          "type": {
            "defined": {
              "name": "matchResult"
            }
          }
        }
      ]
    },
    {
      "name": "stepOffManySeatMatch",
      "discriminator": [
        91,
        242,
        181,
        121,
        69,
        75,
        51,
        40
      ],
      "accounts": [
        {
          "name": "caller",
          "signer": true
        },
        {
          "name": "matchState",
          "writable": true
        },
        {
          "name": "seatPage",
          "writable": true
        },
        {
          "name": "playerAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  99,
                  99,
                  111,
                  117,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "player_account.authority",
                "account": "tesoroAccount"
              }
            ]
          }
        },
        {
          "name": "protections",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  116,
                  101,
                  99,
                  116,
                  105,
                  111,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "playerAccount"
              }
            ]
          }
        },
        {
          "name": "seatMark",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  97,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "matchState"
              },
              {
                "kind": "account",
                "path": "playerAccount"
              }
            ]
          }
        },
        {
          "name": "markPayer",
          "writable": true
        },
        {
          "name": "eventAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  95,
                  95,
                  101,
                  118,
                  101,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "program"
        }
      ],
      "args": [
        {
          "name": "seat",
          "type": "u8"
        }
      ]
    },
    {
      "name": "sweepSurplus",
      "discriminator": [
        144,
        67,
        197,
        177,
        218,
        200,
        50,
        24
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "reserve",
          "writable": true
        },
        {
          "name": "usdoMint"
        },
        {
          "name": "feeAccount",
          "writable": true
        },
        {
          "name": "authority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "updateConfig",
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "feeAccount"
        }
      ],
      "args": [
        {
          "name": "settings",
          "type": {
            "defined": {
              "name": "settings"
            }
          }
        },
        {
          "name": "kycAuthority",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "voidBig",
      "discriminator": [
        88,
        177,
        219,
        23,
        85,
        91,
        186,
        132
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tournament",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  50
                ]
              },
              {
                "kind": "const",
                "value": [
                  116,
                  111,
                  117,
                  114,
                  110,
                  97,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        },
        {
          "name": "prize",
          "type": "u8"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "gameRecord",
      "discriminator": [
        28,
        157,
        20,
        4,
        219,
        32,
        208,
        147
      ]
    },
    {
      "name": "inviteGate",
      "discriminator": [
        56,
        66,
        44,
        13,
        3,
        159,
        191,
        143
      ]
    },
    {
      "name": "kycClaim",
      "discriminator": [
        26,
        29,
        29,
        153,
        164,
        59,
        204,
        210
      ]
    },
    {
      "name": "manySeatMatch",
      "discriminator": [
        9,
        147,
        183,
        140,
        132,
        123,
        76,
        15
      ]
    },
    {
      "name": "matchState",
      "discriminator": [
        250,
        209,
        137,
        70,
        235,
        96,
        121,
        216
      ]
    },
    {
      "name": "pairState",
      "discriminator": [
        229,
        212,
        222,
        222,
        191,
        128,
        176,
        235
      ]
    },
    {
      "name": "profile",
      "discriminator": [
        184,
        101,
        165,
        188,
        95,
        63,
        127,
        188
      ]
    },
    {
      "name": "protectionsState",
      "discriminator": [
        112,
        203,
        73,
        49,
        122,
        32,
        159,
        182
      ]
    },
    {
      "name": "seatMark",
      "discriminator": [
        153,
        119,
        215,
        118,
        224,
        208,
        0,
        143
      ]
    },
    {
      "name": "settlementReceipt",
      "discriminator": [
        52,
        249,
        252,
        121,
        4,
        232,
        187,
        4
      ]
    },
    {
      "name": "sponsorState",
      "discriminator": [
        162,
        205,
        20,
        208,
        250,
        139,
        185,
        61
      ]
    },
    {
      "name": "tesoroAccount",
      "discriminator": [
        50,
        226,
        60,
        36,
        163,
        217,
        197,
        178
      ]
    },
    {
      "name": "tournament",
      "discriminator": [
        175,
        139,
        119,
        242,
        115,
        194,
        57,
        92
      ]
    },
    {
      "name": "txpRecord",
      "discriminator": [
        223,
        7,
        215,
        179,
        98,
        171,
        174,
        61
      ]
    },
    {
      "name": "txpShard",
      "discriminator": [
        171,
        197,
        9,
        144,
        5,
        54,
        29,
        55
      ]
    }
  ],
  "events": [
    {
      "name": "bigPrizeClaimed",
      "discriminator": [
        108,
        169,
        3,
        53,
        90,
        28,
        236,
        115
      ]
    },
    {
      "name": "bigPrizeResolved",
      "discriminator": [
        157,
        170,
        77,
        26,
        42,
        194,
        75,
        70
      ]
    },
    {
      "name": "bigPrizeVoided",
      "discriminator": [
        90,
        171,
        138,
        182,
        139,
        77,
        120,
        99
      ]
    },
    {
      "name": "breakSet",
      "discriminator": [
        29,
        116,
        120,
        35,
        200,
        75,
        195,
        104
      ]
    },
    {
      "name": "cashedOut",
      "discriminator": [
        141,
        169,
        223,
        233,
        161,
        75,
        111,
        255
      ]
    },
    {
      "name": "drawAsked",
      "discriminator": [
        215,
        197,
        78,
        9,
        87,
        69,
        52,
        13
      ]
    },
    {
      "name": "drawRequested",
      "discriminator": [
        59,
        172,
        219,
        42,
        28,
        94,
        93,
        75
      ]
    },
    {
      "name": "entryLimitSet",
      "discriminator": [
        190,
        109,
        224,
        83,
        188,
        254,
        55,
        204
      ]
    },
    {
      "name": "gemasBought",
      "discriminator": [
        169,
        36,
        192,
        148,
        102,
        30,
        17,
        10
      ]
    },
    {
      "name": "manySeatDeparted",
      "discriminator": [
        138,
        91,
        201,
        156,
        220,
        77,
        73,
        196
      ]
    },
    {
      "name": "manySeatOpened",
      "discriminator": [
        179,
        59,
        151,
        189,
        43,
        210,
        22,
        100
      ]
    },
    {
      "name": "manySeatSettled",
      "discriminator": [
        49,
        127,
        71,
        108,
        157,
        31,
        129,
        204
      ]
    },
    {
      "name": "matchClosed",
      "discriminator": [
        230,
        66,
        193,
        250,
        30,
        97,
        94,
        247
      ]
    },
    {
      "name": "matchWon",
      "discriminator": [
        198,
        118,
        27,
        130,
        109,
        143,
        140,
        66
      ]
    },
    {
      "name": "recordExcluded",
      "discriminator": [
        3,
        17,
        113,
        175,
        162,
        178,
        190,
        130
      ]
    },
    {
      "name": "seatRefunded",
      "discriminator": [
        147,
        197,
        9,
        90,
        226,
        28,
        149,
        132
      ]
    },
    {
      "name": "seatSteppedOff",
      "discriminator": [
        4,
        184,
        42,
        10,
        105,
        153,
        71,
        189
      ]
    },
    {
      "name": "seatTaken",
      "discriminator": [
        175,
        78,
        124,
        103,
        251,
        182,
        225,
        198
      ]
    },
    {
      "name": "selfExclusionSet",
      "discriminator": [
        197,
        238,
        181,
        27,
        27,
        153,
        192,
        114
      ]
    },
    {
      "name": "smallPrizePaid",
      "discriminator": [
        168,
        28,
        130,
        244,
        204,
        142,
        17,
        238
      ]
    },
    {
      "name": "surplusSwept",
      "discriminator": [
        10,
        228,
        130,
        83,
        221,
        240,
        210,
        32
      ]
    },
    {
      "name": "tournamentDrawn",
      "discriminator": [
        173,
        215,
        45,
        182,
        149,
        111,
        247,
        87
      ]
    },
    {
      "name": "tournamentOpened",
      "discriminator": [
        128,
        181,
        93,
        175,
        43,
        25,
        219,
        13
      ]
    },
    {
      "name": "tournamentRolledOver",
      "discriminator": [
        44,
        131,
        171,
        61,
        85,
        115,
        97,
        162
      ]
    },
    {
      "name": "tournamentSealed",
      "discriminator": [
        190,
        122,
        88,
        21,
        117,
        17,
        95,
        4
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "unauthorized",
      "msg": "signer is not authorised for this"
    },
    {
      "code": 6001,
      "name": "invalidAccount",
      "msg": "an account is not the one expected"
    },
    {
      "code": 6002,
      "name": "notWritable",
      "msg": "an account must be writable"
    },
    {
      "code": 6003,
      "name": "inviteRequired",
      "msg": "the Invite key must sign while the Invite gate is on"
    },
    {
      "code": 6004,
      "name": "payerNeedsSponsor",
      "msg": "a payer other than the wallet pays only through the sponsor"
    },
    {
      "code": 6005,
      "name": "sponsorPaused",
      "msg": "the sponsor is paused"
    },
    {
      "code": 6006,
      "name": "notSponsorRelayer",
      "msg": "only the sponsor's relayer is repaid"
    },
    {
      "code": 6007,
      "name": "accountsSponsorCap",
      "msg": "the sponsor's cap for new Accounts is spent"
    },
    {
      "code": 6008,
      "name": "profilesSponsorCap",
      "msg": "the sponsor's cap for Profiles is spent"
    },
    {
      "code": 6009,
      "name": "sponsorShort",
      "msg": "the sponsor holds too little SOL"
    },
    {
      "code": 6010,
      "name": "gameProofInvalid",
      "msg": "the Game program or its ProgramData could not be proven"
    },
    {
      "code": 6011,
      "name": "programTooLarge",
      "msg": "the Game program is too large to hash"
    },
    {
      "code": 6012,
      "name": "notGameControl",
      "msg": "signer does not control the Game program"
    },
    {
      "code": 6013,
      "name": "noPendingChange",
      "msg": "no change is waiting"
    },
    {
      "code": 6014,
      "name": "changeDelayNotElapsed",
      "msg": "the change delay has not passed"
    },
    {
      "code": 6015,
      "name": "codeHashMismatch",
      "msg": "the program does not hash to the approved build"
    },
    {
      "code": 6016,
      "name": "notListed",
      "msg": "the Game is not listed"
    },
    {
      "code": 6017,
      "name": "listingCurrent",
      "msg": "the listing already names the current deploy slot"
    },
    {
      "code": 6018,
      "name": "codeChanged",
      "msg": "the program's code changed since it was approved"
    },
    {
      "code": 6019,
      "name": "pairLimitReached",
      "msg": "this pair of Players has started too many Matches today"
    },
    {
      "code": 6020,
      "name": "tooManyOpenMatches",
      "msg": "the Account has too many Matches open"
    },
    {
      "code": 6021,
      "name": "notEnoughGemas",
      "msg": "not enough Gemas"
    },
    {
      "code": 6022,
      "name": "publicNeedsListing",
      "msg": "a public Match needs a Game listed at its approved build"
    },
    {
      "code": 6023,
      "name": "noTournament",
      "msg": "a public Match needs a Tournament: open Tournament 1 first"
    },
    {
      "code": 6024,
      "name": "invalidName",
      "msg": "name must be 3 to 20 letters, digits, spaces, '.', '_' or '-'"
    },
    {
      "code": 6025,
      "name": "invalidAvatar",
      "msg": "no such avatar"
    },
    {
      "code": 6026,
      "name": "wrongMint",
      "msg": "a token account has the wrong mint"
    },
    {
      "code": 6027,
      "name": "aliasedAccount",
      "msg": "two pinned money accounts are the same account"
    },
    {
      "code": 6028,
      "name": "missingAccount",
      "msg": "an account the step needs was not passed"
    },
    {
      "code": 6029,
      "name": "noSurplus",
      "msg": "the Reserve holds nothing beyond the USDO supply"
    },
    {
      "code": 6030,
      "name": "invalidStage",
      "msg": "the Match is not in a state that allows this"
    },
    {
      "code": 6031,
      "name": "expired",
      "msg": "the Match's deadline has passed: only a refund can happen"
    },
    {
      "code": 6032,
      "name": "notExpired",
      "msg": "the Match's deadline has not passed"
    },
    {
      "code": 6033,
      "name": "gameUpgraded",
      "msg": "the Game's program changed since the Match opened: only a refund can happen"
    },
    {
      "code": 6034,
      "name": "invalidEntry",
      "msg": "entry is not one of 1, 5 or 10 Gemas"
    },
    {
      "code": 6035,
      "name": "termsMismatch",
      "msg": "the Match's terms differ from the ones accepted"
    },
    {
      "code": 6036,
      "name": "selfMatch",
      "msg": "a Player cannot join their own Match"
    },
    {
      "code": 6037,
      "name": "invalidDeadline",
      "msg": "the new deadline is out of range"
    },
    {
      "code": 6038,
      "name": "receiptTooYoung",
      "msg": "the receipt cannot be closed yet"
    },
    {
      "code": 6039,
      "name": "pairWindowOpen",
      "msg": "the pair record is still in its window"
    },
    {
      "code": 6040,
      "name": "badSeatBounds",
      "msg": "a car has 2 to 100 seats, its minimum at most its maximum"
    },
    {
      "code": 6041,
      "name": "boardingOver",
      "msg": "boarding has ended"
    },
    {
      "code": 6042,
      "name": "carFull",
      "msg": "no free seat"
    },
    {
      "code": 6043,
      "name": "belowMinimum",
      "msg": "too few seats to depart"
    },
    {
      "code": 6044,
      "name": "badResult",
      "msg": "a placed result names one to three distinct taken seats"
    },
    {
      "code": 6045,
      "name": "notSeated",
      "msg": "the seat is not taken by this Player"
    },
    {
      "code": 6046,
      "name": "nothingToRefund",
      "msg": "no seat on this page is owed a refund"
    },
    {
      "code": 6047,
      "name": "carNotFinished",
      "msg": "the car is not finished"
    },
    {
      "code": 6048,
      "name": "wrongTournamentStage",
      "msg": "the Tournament is not at the stage this step needs"
    },
    {
      "code": 6049,
      "name": "sealNotStarted",
      "msg": "sealing starts at the Tournament's end plus its seal grace"
    },
    {
      "code": 6050,
      "name": "sealIncomplete",
      "msg": "not every TXP record is sealed yet"
    },
    {
      "code": 6051,
      "name": "wrongRecord",
      "msg": "the account is not a TXP record or shard of this Tournament"
    },
    {
      "code": 6052,
      "name": "reviewOver",
      "msg": "the review window is over"
    },
    {
      "code": 6053,
      "name": "reviewNotOver",
      "msg": "the review window is still open"
    },
    {
      "code": 6054,
      "name": "drawOutOfOrder",
      "msg": "Tournaments are drawn in order: the previous one has not requested its draw"
    },
    {
      "code": 6055,
      "name": "staleRequest",
      "msg": "this answer is not for the outstanding draw request"
    },
    {
      "code": 6056,
      "name": "alreadyAsked",
      "msg": "this answer window's draw request was already made"
    },
    {
      "code": 6057,
      "name": "resolveOutOfOrder",
      "msg": "big prizes are resolved in order"
    },
    {
      "code": 6058,
      "name": "noSuchPrize",
      "msg": "the plan has no such prize"
    },
    {
      "code": 6059,
      "name": "recordDoesNotCover",
      "msg": "the record does not cover the drawn point"
    },
    {
      "code": 6060,
      "name": "prizeNotClaimable",
      "msg": "the prize is not resolved, went to the Rollover or was already paid"
    },
    {
      "code": 6061,
      "name": "notTheWinner",
      "msg": "the Account did not win this prize"
    },
    {
      "code": 6062,
      "name": "kycExpired",
      "msg": "the ID check's approval has expired"
    },
    {
      "code": 6063,
      "name": "claimWindowClosed",
      "msg": "the claim window is over"
    },
    {
      "code": 6064,
      "name": "claimWindowOpen",
      "msg": "the claim window is still open"
    },
    {
      "code": 6065,
      "name": "duplicateAccount",
      "msg": "an account was passed twice"
    },
    {
      "code": 6066,
      "name": "notThisWindow",
      "msg": "this draw request is for another answer window or provider"
    },
    {
      "code": 6067,
      "name": "noBackup",
      "msg": "this Tournament has no backup randomness provider"
    },
    {
      "code": 6068,
      "name": "wrongBackupAnswer",
      "msg": "the account is not the backup request this draw is waiting on"
    },
    {
      "code": 6069,
      "name": "backupAnswered",
      "msg": "the backup provider has answered: draw with its answer"
    },
    {
      "code": 6070,
      "name": "notAnswered",
      "msg": "the backup provider has not answered"
    },
    {
      "code": 6071,
      "name": "feeTooHigh",
      "msg": "the provider took more lamports than allowed, or changed the payer's account"
    },
    {
      "code": 6072,
      "name": "answerTooLate",
      "msg": "the answer came after its window ended"
    },
    {
      "code": 6073,
      "name": "backupAlreadyAsked",
      "msg": "the backup request already exists"
    }
  ],
  "types": [
    {
      "name": "askedFrom",
      "docs": [
        "Who the latest draw request went to."
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "nobody"
          },
          {
            "name": "magicBlock"
          },
          {
            "name": "orao"
          }
        ]
      }
    },
    {
      "name": "avatarChoice",
      "docs": [
        "Which picture a Player shows."
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "default"
          },
          {
            "name": "nameService"
          },
          {
            "name": "animal",
            "fields": [
              "u8"
            ]
          }
        ]
      }
    },
    {
      "name": "backupVrf",
      "docs": [
        "The draw's backup randomness provider. What each value means (program, layouts, windows) is",
        "fixed under [`RULES_VERSION`]: a different meaning is a new value."
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "none"
          },
          {
            "name": "orao"
          }
        ]
      }
    },
    {
      "name": "bigPrizeClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "prize",
            "type": "u8"
          },
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "wallet",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "bigPrizeFlags",
      "docs": [
        "One flag per big prize (grand prize 0, then 1..=10)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          "u16"
        ]
      }
    },
    {
      "name": "bigPrizeResolved",
      "docs": [
        "Big prize `prize` (0 grand) landed on `point`, covered by `account`'s record. `won` false: it",
        "goes to the Rollover (already a big winner, excluded, or no money)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "prize",
            "type": "u8"
          },
          {
            "name": "point",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "account",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "won",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "bigPrizeVoided",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "prize",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "breakSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "until",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "cashedOut",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "wallet",
            "type": "pubkey"
          },
          {
            "name": "usdo",
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "received",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "rulesVersion",
            "type": "u16"
          },
          {
            "name": "usdcMint",
            "docs": [
              "The pinned money accounts. Each instruction checks the accounts it is given against these."
            ],
            "type": "pubkey"
          },
          {
            "name": "usdoMint",
            "type": "pubkey"
          },
          {
            "name": "reserve",
            "docs": [
              "USDC held against every USDO: `[\"v2\", \"reserve\"]`, owned by the authority PDA."
            ],
            "type": "pubkey"
          },
          {
            "name": "rollover",
            "docs": [
              "USDO carried to the next draw: `[\"v2\", \"rollover\"]`, owned by the authority PDA."
            ],
            "type": "pubkey"
          },
          {
            "name": "feeAccount",
            "docs": [
              "Tesoro's USDC account for the Purchase and Cash-out Fees (not owned by the program)."
            ],
            "type": "pubkey"
          },
          {
            "name": "authorityBump",
            "type": "u8"
          },
          {
            "name": "settings",
            "type": {
              "defined": {
                "name": "settings"
              }
            }
          },
          {
            "name": "kycAuthority",
            "docs": [
              "Co-signs big-prize claims after the ID check (ticket 03)."
            ],
            "type": "pubkey"
          },
          {
            "name": "latestTournament",
            "docs": [
              "The highest Tournament number opened (zero: none yet)."
            ],
            "type": "u64"
          },
          {
            "name": "backupVrf",
            "docs": [
              "The draw's backup randomness for Tournaments opened from now on (ticket 08)."
            ],
            "type": {
              "defined": {
                "name": "backupVrf"
              }
            }
          }
        ]
      }
    },
    {
      "name": "drawAsked",
      "docs": [
        "The draw's request for `window` went to `provider` (ORAO: `orao_request` is its account)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "window",
            "type": "u64"
          },
          {
            "name": "provider",
            "type": {
              "defined": {
                "name": "askedFrom"
              }
            }
          }
        ]
      }
    },
    {
      "name": "drawRequested",
      "docs": [
        "The prize money is frozen and planned. `nonce` is the VRF request (none when nothing is drawn)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "frozen",
            "type": "u64"
          },
          {
            "name": "promised",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "entryLimit",
      "docs": [
        "The Gemas a Player may enter in one period. Zero is off."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "gemas",
            "docs": [
              "The limit in force, before any due raise (zero = off)."
            ],
            "type": "u64"
          },
          {
            "name": "pendingGemas",
            "docs": [
              "A raise waiting for `pending_at` (zero `pending_at` = none). A pending zero means \"off\"."
            ],
            "type": "u64"
          },
          {
            "name": "pendingAt",
            "type": "i64"
          },
          {
            "name": "windowStart",
            "docs": [
              "When the current period began (zero = no entry counted yet) and the Gemas entered in it."
            ],
            "type": "i64"
          },
          {
            "name": "windowUsed",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "entryLimitSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "gemas",
            "type": "u64"
          },
          {
            "name": "pendingGemas",
            "type": "u64"
          },
          {
            "name": "pendingAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "gameRecord",
      "docs": [
        "One Game. Registered once by whoever controls its program (see `registry`); its settle",
        "authority is changed only by that same control, after `GAME_CHANGE_DELAY_SECS`. Listing is",
        "written by the admin: only a Listed Game, at the build the admin approved, offers public Matches."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "game",
            "type": "pubkey"
          },
          {
            "name": "settleAuthority",
            "docs": [
              "Only this key may settle the Game's Matches (a PDA of the Game program)."
            ],
            "type": "pubkey"
          },
          {
            "name": "pendingAt",
            "docs": [
              "Unix time a proposed change was made; zero while none is waiting."
            ],
            "type": "i64"
          },
          {
            "name": "pendingBy",
            "type": "pubkey"
          },
          {
            "name": "pendingSettleAuthority",
            "type": "pubkey"
          },
          {
            "name": "listedUntil",
            "docs": [
              "The Game counts as listed until this unix time (admin). Zero: never listed."
            ],
            "type": "i64"
          },
          {
            "name": "approvedSlot",
            "docs": [
              "The deploy slot the admin approved."
            ],
            "type": "u64"
          },
          {
            "name": "approvedHash",
            "docs": [
              "SHA-256 of the approved build's executable bytes without trailing zeros."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "listingEpoch",
            "docs": [
              "Counts the builds the admin approved (bumped only when the hash changes)."
            ],
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "gemasBought",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "wallet",
            "type": "pubkey"
          },
          {
            "name": "gemas",
            "type": "u64"
          },
          {
            "name": "payWith",
            "type": {
              "defined": {
                "name": "payWith"
              }
            }
          },
          {
            "name": "fee",
            "docs": [
              "The Purchase Fee in USDC sent to the fee account."
            ],
            "type": "u64"
          },
          {
            "name": "toPool",
            "docs": [
              "USDO that went into the Pool."
            ],
            "type": "u64"
          },
          {
            "name": "tournament",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "inviteGate",
      "docs": [
        "The Invite gate: while `required`, `create_account` needs `key` as an extra signer."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "required",
            "type": "bool"
          },
          {
            "name": "key",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "kycClaim",
      "docs": [
        "A person (identity nullifier from the ID check) claimed a big prize of Tournament `n`; a second",
        "claim by the same person in the same Tournament fails on creating this account."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "prize",
            "type": "u8"
          },
          {
            "name": "account",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "manySeatDeparted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "car",
            "type": "pubkey"
          },
          {
            "name": "aboard",
            "type": "u8"
          },
          {
            "name": "tournament",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "manySeatMatch",
      "docs": [
        "A many-seat Match (a Railcar car) at `[\"v2\", \"match\", opener Account, n]`, the address shape of",
        "a head-to-head Match; its seats are in `SeatPage`s. Read in place (zero-copy) by core and by",
        "the Game."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "rulesVersion",
            "docs": [
              "`RULES_VERSION` (little endian)."
            ],
            "type": {
              "array": [
                "u8",
                2
              ]
            }
          },
          {
            "name": "listingEpoch",
            "docs": [
              "`GameRecord.listing_epoch` when the car opened (little endian)."
            ],
            "type": {
              "array": [
                "u8",
                4
              ]
            }
          },
          {
            "name": "receiptBump",
            "docs": [
              "The canonical bump of the car's `SettlementReceipt`, found once at open so the result's",
              "cost does not depend on it."
            ],
            "type": "u8"
          },
          {
            "name": "payer",
            "docs": [
              "Who paid the rent of this account; it goes back there when the car is closed."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "inner",
            "type": {
              "defined": {
                "name": "manySeatRecord"
              }
            }
          }
        ]
      }
    },
    {
      "name": "manySeatOpened",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "car",
            "type": "pubkey"
          },
          {
            "name": "opener",
            "type": "pubkey"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "game",
            "type": "pubkey"
          },
          {
            "name": "entry",
            "type": "u64"
          },
          {
            "name": "minSeats",
            "type": "u8"
          },
          {
            "name": "maxSeats",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "manySeatRecord",
      "docs": [
        "The many-seat Match record (`state::ManySeatMatch`), read and written in place by core and",
        "read in place by the Game. Byte arrays only (alignment 1, no padding)."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "opener",
            "docs": [
              "The id: the opener's Account and its `next_match` (little endian)."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "n",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "game",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "settleAuthority",
            "docs": [
              "The Game's settle authority when the car opened: only it departs and settles."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "deploySlot",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "entry",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "openedAt",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "deadlineAbs",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "minSince",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "firstMinAt",
            "docs": [
              "When `seated` first reached `min_seats`; never cleared (a Game's fixed departure time)."
            ],
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "departedAt",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "refundAfter",
            "docs": [
              "From departure: anyone may refund the car from this time on."
            ],
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "tournament",
            "docs": [
              "The Tournament current at departure (0 before)."
            ],
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "minSeats",
            "type": "u8"
          },
          {
            "name": "maxSeats",
            "type": "u8"
          },
          {
            "name": "seated",
            "docs": [
              "Seats taken right now."
            ],
            "type": "u8"
          },
          {
            "name": "aboard",
            "docs": [
              "Seats aboard at departure: the TXP budget's base."
            ],
            "type": "u8"
          },
          {
            "name": "pages",
            "docs": [
              "Seat pages created so far (always in order, page `pages` is the next one)."
            ],
            "type": "u8"
          },
          {
            "name": "stage",
            "type": "u8"
          },
          {
            "name": "kind",
            "docs": [
              "How the car ended (`RunKind` code), once its result or refund is in."
            ],
            "type": "u8"
          },
          {
            "name": "owed",
            "docs": [
              "While Refunding: seats still to be paid back."
            ],
            "type": "u8"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                7
              ]
            }
          }
        ]
      }
    },
    {
      "name": "manySeatResult",
      "docs": [
        "The Game's result for a departed car. Only two shapes exist: every seat refunded with no TXP,",
        "or no refund and the last one to three off placed (core computes their TXP)."
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "refund"
          },
          {
            "name": "placed",
            "fields": [
              {
                "name": "seats",
                "type": "bytes"
              }
            ]
          }
        ]
      }
    },
    {
      "name": "manySeatSettled",
      "docs": [
        "A car's outcome is final: `places` (last off first) for a placed ride, empty for a refund",
        "(`kind`, as `MatchClosed.kind`), whose seats are then paid back page by page."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "car",
            "type": "pubkey"
          },
          {
            "name": "opener",
            "type": "pubkey"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "game",
            "type": "pubkey"
          },
          {
            "name": "entry",
            "type": "u64"
          },
          {
            "name": "aboard",
            "type": "u8"
          },
          {
            "name": "kind",
            "type": "u8"
          },
          {
            "name": "tournament",
            "type": "u64"
          },
          {
            "name": "places",
            "type": {
              "vec": {
                "defined": {
                  "name": "placedSeat"
                }
              }
            }
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "matchClosed",
      "docs": [
        "A Match closed (settled or refunded). `kind`: 0 win, 1 no-show, 2 draw, 3 cancelled,",
        "4 abandoned, 5 game upgraded, 6 refunded by the Game. `winner` 255: none."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "opener",
            "type": "pubkey"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "game",
            "type": "pubkey"
          },
          {
            "name": "kind",
            "type": "u8"
          },
          {
            "name": "winner",
            "type": "u8"
          },
          {
            "name": "entry",
            "type": "u64"
          },
          {
            "name": "private",
            "type": "bool"
          },
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "aPlayer",
            "type": "pubkey"
          },
          {
            "name": "bPlayer",
            "type": "pubkey"
          },
          {
            "name": "openedAt",
            "type": "i64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "matchId",
      "docs": [
        "A Match id: the opener's Account and its counter value."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "opener",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "n",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "matchMeta",
      "docs": [
        "Terms beyond the entry fixed at open."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "private",
            "docs": [
              "A private Match (a Challenge): the winner takes both entries, no TXP."
            ],
            "type": "bool"
          },
          {
            "name": "asset",
            "docs": [
              "A Game parameter (Hold'em speed, Trading Duel asset)."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "matchRecord",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "id",
            "type": {
              "defined": {
                "name": "matchId"
              }
            }
          },
          {
            "name": "meta",
            "type": {
              "defined": {
                "name": "matchMeta"
              }
            }
          },
          {
            "name": "game",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "settleAuthority",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "deploySlot",
            "docs": [
              "The Game program's deploy slot when the Match opened."
            ],
            "type": "u64"
          },
          {
            "name": "entry",
            "docs": [
              "The entry of each side, in Gema base units."
            ],
            "type": "u64"
          },
          {
            "name": "openedAt",
            "type": "i64"
          },
          {
            "name": "deadline",
            "docs": [
              "The Game settles before this; anyone refunds from it on (extendable, never past",
              "`deadline_abs`)."
            ],
            "type": "i64"
          },
          {
            "name": "deadlineAbs",
            "docs": [
              "Fixed at open: no extension moves past it."
            ],
            "type": "i64"
          },
          {
            "name": "a",
            "type": {
              "defined": {
                "name": "party"
              }
            }
          },
          {
            "name": "b",
            "type": {
              "option": {
                "defined": {
                  "name": "party"
                }
              }
            }
          },
          {
            "name": "pairedAt",
            "docs": [
              "When the joiner joined (zero while Open)."
            ],
            "type": "i64"
          },
          {
            "name": "tournament",
            "docs": [
              "The Tournament current when the Match was paired (zero while Open, or none opened yet)."
            ],
            "type": "u64"
          },
          {
            "name": "stage",
            "type": {
              "defined": {
                "name": "stage"
              }
            }
          },
          {
            "name": "kind",
            "type": {
              "option": {
                "defined": {
                  "name": "runKind"
                }
              }
            }
          }
        ]
      }
    },
    {
      "name": "matchResult",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "opener"
          },
          {
            "name": "joiner"
          },
          {
            "name": "draw"
          },
          {
            "name": "noShow"
          }
        ]
      }
    },
    {
      "name": "matchState",
      "docs": [
        "A head-to-head Match: `[\"v2\", \"match\", opener Account, n]`. Gemas entered sit here (as the",
        "record's entries) until the Match closes."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "rulesVersion",
            "type": "u16"
          },
          {
            "name": "inner",
            "type": {
              "defined": {
                "name": "matchRecord"
              }
            }
          },
          {
            "name": "listingEpoch",
            "docs": [
              "`GameRecord.listing_epoch` when the Match opened."
            ],
            "type": "u32"
          },
          {
            "name": "payer",
            "docs": [
              "Who paid the rent of this account; it goes back there when the Match is closed."
            ],
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "matchWon",
      "docs": [
        "A decisive Match: who won what. `txp` and `tournament` are zero for a private Match."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "opener",
            "type": "pubkey"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "game",
            "type": "pubkey"
          },
          {
            "name": "entry",
            "type": "u64"
          },
          {
            "name": "player",
            "type": "pubkey"
          },
          {
            "name": "loser",
            "type": "pubkey"
          },
          {
            "name": "private",
            "type": "bool"
          },
          {
            "name": "gemas",
            "docs": [
              "Gemas credited to the winner (both entries in a private Match, zero in a public one)."
            ],
            "type": "u64"
          },
          {
            "name": "txp",
            "type": "u64"
          },
          {
            "name": "tournament",
            "type": "u64"
          },
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "openedAt",
            "type": "i64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "pairState",
      "docs": [
        "How many Matches one opener-to-joiner pair has started in the current window."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "payer",
            "docs": [
              "Who paid the record's rent; `close_pair` returns it there."
            ],
            "type": "pubkey"
          },
          {
            "name": "windowStart",
            "type": "i64"
          },
          {
            "name": "count",
            "type": "u16"
          },
          {
            "name": "opener",
            "type": "pubkey"
          },
          {
            "name": "joiner",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "party",
      "docs": [
        "One entrant: the Player's Account and the seat key that plays the side (the wallet when it",
        "named none). `limit_from` is the start of the Entry Limit period the entry counted in (zero:",
        "not counted), so a refund can give it back."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "player",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "signer",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "limitFrom",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "payWith",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "usdc"
          },
          {
            "name": "usdo"
          }
        ]
      }
    },
    {
      "name": "placedSeat",
      "docs": [
        "One placed seat of a ride and the TXP it earned."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "seat",
            "type": "u8"
          },
          {
            "name": "player",
            "type": "pubkey"
          },
          {
            "name": "txp",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "planData",
      "docs": [
        "What a Tournament pays, fixed when the draw is requested (`tournament_rules::plan::PrizePlan`)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "grand",
            "type": "u64"
          },
          {
            "name": "bigEach",
            "type": "u64"
          },
          {
            "name": "bigCount",
            "type": "u8"
          },
          {
            "name": "smallPrize",
            "type": "u64"
          },
          {
            "name": "smallCount",
            "type": "u32"
          },
          {
            "name": "remainder",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "prizeRulesData",
      "docs": [
        "The prize rules as stored on chain (the shared crate's `PrizeRules`, with Borsh)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "grandBps",
            "type": "u16"
          },
          {
            "name": "bigCount",
            "type": "u8"
          },
          {
            "name": "bigBps",
            "type": "u16"
          },
          {
            "name": "smallBps",
            "type": "u16"
          },
          {
            "name": "smallPrize",
            "type": "u64"
          },
          {
            "name": "maxSmall",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "profile",
      "docs": [
        "A Player's chosen display name and picture: `[\"v2\", \"profile\", account]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "nameLen",
            "type": "u8"
          },
          {
            "name": "name",
            "type": {
              "array": [
                "u8",
                20
              ]
            }
          },
          {
            "name": "avatar",
            "type": {
              "defined": {
                "name": "avatarChoice"
              }
            }
          },
          {
            "name": "nameWallet",
            "docs": [
              "A Solana wallet that co-signed `set_name_wallet`: its primary .sol name shows."
            ],
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "protections",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "entryLimit",
            "type": {
              "defined": {
                "name": "entryLimit"
              }
            }
          },
          {
            "name": "breakUntil",
            "docs": [
              "A Break: no Match entries and no Gema purchases until this time."
            ],
            "type": "i64"
          },
          {
            "name": "selfExclusionUntil",
            "docs": [
              "A Self-Exclusion: no Match entries and no Gema purchases until this time (longer than a Break)."
            ],
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                48
              ]
            }
          }
        ]
      }
    },
    {
      "name": "protectionsState",
      "docs": [
        "A Player's Protections: `[\"v2\", \"protections\", account]`, created by the first Protection the",
        "Player sets. No account means no Protection is in force."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "inner",
            "type": {
              "defined": {
                "name": "protections"
              }
            }
          }
        ]
      }
    },
    {
      "name": "receipt",
      "docs": [
        "Written when a Match closes: proof, in core, that its outcome is final."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "id",
            "type": {
              "defined": {
                "name": "matchId"
              }
            }
          },
          {
            "name": "kind",
            "type": {
              "defined": {
                "name": "runKind"
              }
            }
          },
          {
            "name": "at",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "recordExcluded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "account",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "runKind",
      "docs": [
        "How a Match ended."
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "win",
            "fields": [
              {
                "name": "winner",
                "type": "u8"
              }
            ]
          },
          {
            "name": "noShow"
          },
          {
            "name": "draw"
          },
          {
            "name": "cancelled"
          },
          {
            "name": "abandoned"
          },
          {
            "name": "gameUpgraded"
          },
          {
            "name": "byGame"
          },
          {
            "name": "placed"
          }
        ]
      }
    },
    {
      "name": "seatMark",
      "docs": [
        "An Account's seat in a many-seat Match: `[\"v2\", \"seat\", match, account]`. Its existence keeps",
        "an Account to one seat per car, so a car's TXP budget counts distinct Players. Closed at a",
        "step-off, or by anyone once the car is finished; the rent goes back to `payer`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "matchKey",
            "type": "pubkey"
          },
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "seat",
            "type": "u8"
          },
          {
            "name": "payer",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "seatRefunded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "car",
            "type": "pubkey"
          },
          {
            "name": "seat",
            "type": "u8"
          },
          {
            "name": "player",
            "type": "pubkey"
          },
          {
            "name": "gemas",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "seatSteppedOff",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "car",
            "type": "pubkey"
          },
          {
            "name": "seat",
            "type": "u8"
          },
          {
            "name": "player",
            "type": "pubkey"
          },
          {
            "name": "gemas",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "seatTaken",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "car",
            "type": "pubkey"
          },
          {
            "name": "seat",
            "type": "u8"
          },
          {
            "name": "player",
            "type": "pubkey"
          },
          {
            "name": "signer",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "selfExclusionSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "until",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "settings",
      "docs": [
        "The admin settings with program bounds. A Tournament snapshots them when it opens."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "purchaseFeeBps",
            "type": "u16"
          },
          {
            "name": "cashoutFeeBps",
            "type": "u16"
          },
          {
            "name": "prizeRules",
            "type": {
              "defined": {
                "name": "prizeRulesData"
              }
            }
          },
          {
            "name": "maxPayoutPerTxp",
            "docs": [
              "The Payout cap: USDO base units per TXP."
            ],
            "type": "u64"
          },
          {
            "name": "tournamentSecs",
            "type": "i64"
          },
          {
            "name": "sealGraceSecs",
            "type": "i64"
          },
          {
            "name": "reviewSecs",
            "type": "i64"
          },
          {
            "name": "claimSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "settlementReceipt",
      "docs": [
        "Written when a Match closes: `[\"v2\", \"settled\", match]`. Games read `receipt.at` before reusing",
        "a table. Refundable to whoever paid it after `RECEIPT_KEEP_SECS`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "matchKey",
            "type": "pubkey"
          },
          {
            "name": "payer",
            "type": "pubkey"
          },
          {
            "name": "receipt",
            "type": {
              "defined": {
                "name": "receipt"
              }
            }
          }
        ]
      }
    },
    {
      "name": "smallPrizePaid",
      "docs": [
        "Small prize `prize` landed on `point` in `account`'s record. `to_rollover`: the record was excluded."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "prize",
            "type": "u32"
          },
          {
            "name": "point",
            "type": "u64"
          },
          {
            "name": "account",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "toRollover",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "sponsorState",
      "docs": [
        "Pays rent the program sponsors for Players: their Account and Profile (never refunded), capped."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "relayer",
            "docs": [
              "Only this key's payments are repaid."
            ],
            "type": "pubkey"
          },
          {
            "name": "paused",
            "docs": [
              "While set, nothing is sponsored."
            ],
            "type": "bool"
          },
          {
            "name": "accountsCap",
            "type": "u64"
          },
          {
            "name": "accountsSpent",
            "type": "u64"
          },
          {
            "name": "profilesCap",
            "type": "u64"
          },
          {
            "name": "profilesSpent",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "stage",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "open"
          },
          {
            "name": "active"
          },
          {
            "name": "closed"
          }
        ]
      }
    },
    {
      "name": "surplusSwept",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "tesoroAccount",
      "docs": [
        "A Player. `[\"v2\", \"account\", wallet]`. Gemas are a balance here, in base units (no mint and no",
        "transfer instruction). They move only by purchase, entry, refund and private win."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "authority",
            "docs": [
              "The wallet the Account belongs to; prizes go to its USDO account."
            ],
            "type": "pubkey"
          },
          {
            "name": "gemas",
            "type": "u64"
          },
          {
            "name": "nextMatch",
            "docs": [
              "The id of the Account's next Match: only goes up, so a Match id is never reused."
            ],
            "type": "u64"
          },
          {
            "name": "openMatches",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "tournament",
      "docs": [
        "One Tournament: `[\"v2\", \"tournament\", n]`. Never closed for good: a closed Tournament keeps a",
        "tombstone, so its number can never be opened again."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "rulesVersion",
            "type": "u16"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "start",
            "type": "i64"
          },
          {
            "name": "end",
            "type": "i64"
          },
          {
            "name": "rules",
            "type": {
              "defined": {
                "name": "tournamentRules"
              }
            }
          },
          {
            "name": "stage",
            "type": {
              "defined": {
                "name": "tournamentStage"
              }
            }
          },
          {
            "name": "poolBump",
            "docs": [
              "The Pool's bump (`[\"v2\", \"pool\", n]`)."
            ],
            "type": "u8"
          },
          {
            "name": "totalTxp",
            "docs": [
              "Every record's TXP, set when sealing ends (settles write only records and shards, so the",
              "Tournament is never a hot account)."
            ],
            "type": "u64"
          },
          {
            "name": "payer",
            "docs": [
              "Who opened it: the Pool's rent goes back there when the Tournament closes."
            ],
            "type": "pubkey"
          },
          {
            "name": "sealCursor",
            "docs": [
              "Where the next sealed record starts."
            ],
            "type": "u64"
          },
          {
            "name": "sealedAt",
            "type": "i64"
          },
          {
            "name": "frozen",
            "docs": [
              "The prize money the draw froze (Pool and Rollover under the Payout cap)."
            ],
            "type": "u64"
          },
          {
            "name": "plan",
            "type": {
              "defined": {
                "name": "planData"
              }
            }
          },
          {
            "name": "backupVrf",
            "docs": [
              "The backup snapshotted when the Tournament opened."
            ],
            "type": {
              "defined": {
                "name": "backupVrf"
              }
            }
          },
          {
            "name": "drawFrom",
            "docs": [
              "When the draw froze: the answer windows count from here (`tournament_rules::draw`)."
            ],
            "type": "i64"
          },
          {
            "name": "reqAsked",
            "docs": [
              "The latest request: who it went to, its window (MagicBlock's nonce), the unix time its",
              "window ends (a MagicBlock answer counts only before it), and whether it is unanswered."
            ],
            "type": {
              "defined": {
                "name": "askedFrom"
              }
            }
          },
          {
            "name": "reqWindow",
            "type": "u64"
          },
          {
            "name": "reqEnd",
            "type": "i64"
          },
          {
            "name": "reqPending",
            "type": "bool"
          },
          {
            "name": "oraoSeed",
            "docs": [
              "The latest ORAO candidate: its seed and ORAO's request account for it."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "oraoRequest",
            "type": "pubkey"
          },
          {
            "name": "randomness",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "drawnAt",
            "type": "i64"
          },
          {
            "name": "bigResolved",
            "docs": [
              "Big prizes resolve in order: the next one to resolve."
            ],
            "type": "u8"
          },
          {
            "name": "bigWinners",
            "docs": [
              "The TesoroAccount each resolved big prize went to (default key: none)."
            ],
            "type": {
              "array": [
                "pubkey",
                11
              ]
            }
          },
          {
            "name": "bigToRollover",
            "docs": [
              "Big prizes that go to the Rollover (repeat Account, excluded record, voided, no money)."
            ],
            "type": {
              "defined": {
                "name": "bigPrizeFlags"
              }
            }
          },
          {
            "name": "bigPaid",
            "docs": [
              "Big prizes claimed."
            ],
            "type": {
              "defined": {
                "name": "bigPrizeFlags"
              }
            }
          },
          {
            "name": "smallDone",
            "docs": [
              "Bit `k`: small prize `k` was paid (to its winner, or to the Rollover for an excluded record)."
            ],
            "type": {
              "array": [
                "u8",
                512
              ]
            }
          },
          {
            "name": "recordsDigest",
            "docs": [
              "Running SHA-256 of the TXP allocations in seal order. Final before review."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "tournamentDrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "randomness",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "tournamentOpened",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "start",
            "type": "i64"
          },
          {
            "name": "end",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "tournamentRolledOver",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "tournamentRules",
      "docs": [
        "What a Tournament snapshots of Config when it opens: its rules never change afterwards."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "prizeRules",
            "type": {
              "defined": {
                "name": "prizeRulesData"
              }
            }
          },
          {
            "name": "maxPayoutPerTxp",
            "type": "u64"
          },
          {
            "name": "sealGraceSecs",
            "type": "i64"
          },
          {
            "name": "reviewSecs",
            "type": "i64"
          },
          {
            "name": "claimSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "tournamentSealed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "totalTxp",
            "type": "u64"
          },
          {
            "name": "recordsDigest",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "tournamentStage",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "running"
          },
          {
            "name": "sealed"
          },
          {
            "name": "drawing"
          },
          {
            "name": "drawn"
          },
          {
            "name": "rolledOver"
          },
          {
            "name": "closed"
          }
        ]
      }
    },
    {
      "name": "txpRecord",
      "docs": [
        "An Account's TXP in one Tournament: `[\"v2\", \"txp\", n, account]`, created by the first settle that",
        "gives the Account TXP in Tournament `n`, written only by settles."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "account",
            "docs": [
              "The `TesoroAccount` (not the wallet)."
            ],
            "type": "pubkey"
          },
          {
            "name": "txp",
            "type": "u64"
          },
          {
            "name": "sealedStart",
            "docs": [
              "Where sealing laid this record on the line (`sealed_start .. sealed_start + txp`)."
            ],
            "type": "u64"
          },
          {
            "name": "sealed",
            "type": "bool"
          },
          {
            "name": "excluded",
            "type": "bool"
          },
          {
            "name": "payer",
            "docs": [
              "Who paid the rent (the settle's payer); `close_record` returns it there."
            ],
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "txpShard",
      "docs": [
        "One of 16 per-Tournament counters: `[\"v2\", \"tshard\", n, k]`. Sealing finishes when every shard",
        "has sealed as many records as it created."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "index",
            "type": "u8"
          },
          {
            "name": "records",
            "type": "u64"
          },
          {
            "name": "totalTxp",
            "type": "u64"
          },
          {
            "name": "sealed",
            "type": "u64"
          },
          {
            "name": "payer",
            "docs": [
              "Who paid the rent; it goes back when the Tournament closes."
            ],
            "type": "pubkey"
          }
        ]
      }
    }
  ]
};
