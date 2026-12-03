# Billy tool reference

Generated from `tools.json`. Run `billy tools describe NAME` for a schema.

## `tabs_context`

List Billy-managed tabs; optionally create a blank tab.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "createIfEmpty": {
      "type": "boolean"
    }
  },
  "required": [],
  "additionalProperties": false
}
```

## `tabs_create`

Create a blank Billy-managed tab.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {},
  "required": [],
  "additionalProperties": false
}
```

## `navigate`

Start HTTP(S) navigation; inspect the page to verify completion.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "url": {
      "type": "string",
      "format": "uri"
    }
  },
  "required": [
    "tabId",
    "url"
  ],
  "additionalProperties": false
}
```

## `read_page`

Read bounded visible page text and fresh element references.

Mode: read. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    }
  },
  "required": [
    "tabId"
  ],
  "additionalProperties": false
}
```

## `inspect_dom`

Inspect a bounded DOM subtree with input values removed.

Mode: read. Automatic retry eligible: true.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "selector": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    }
  },
  "required": [
    "tabId",
    "selector"
  ],
  "additionalProperties": false
}
```

## `computed_styles`

Read selected computed CSS properties.

Mode: read. Automatic retry eligible: true.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "selector": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    },
    "properties": {
      "type": "array",
      "maxItems": 40,
      "items": {
        "type": "string",
        "maxLength": 100
      }
    }
  },
  "required": [
    "tabId",
    "selector"
  ],
  "additionalProperties": false
}
```

## `screenshot`

Capture the viewport to a private local image.

Mode: read. Automatic retry eligible: true.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    }
  },
  "required": [
    "tabId"
  ],
  "additionalProperties": false
}
```

## `click`

Perform a browser click action; never automatically retry.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "ref": {
      "type": "string"
    },
    "selector": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    }
  },
  "required": [
    "tabId"
  ],
  "additionalProperties": false,
  "anyOf": [
    {
      "required": [
        "ref"
      ]
    },
    {
      "required": [
        "selector"
      ]
    }
  ]
}
```

## `fill`

Perform a browser fill action; never automatically retry.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "ref": {
      "type": "string"
    },
    "value": {
      "type": "string",
      "maxLength": 100000
    },
    "selector": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    }
  },
  "required": [
    "tabId",
    "value"
  ],
  "additionalProperties": false,
  "anyOf": [
    {
      "required": [
        "ref"
      ]
    },
    {
      "required": [
        "selector"
      ]
    }
  ]
}
```

## `key`

Perform a browser key action; never automatically retry.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "key": {
      "type": "string"
    }
  },
  "required": [
    "tabId",
    "key"
  ],
  "additionalProperties": false
}
```

## `debug_capture`

Capture bounded console, exception and network metadata.

Mode: observe. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "durationMs": {
      "type": "integer",
      "minimum": 100,
      "maximum": 5000
    }
  },
  "required": [
    "tabId"
  ],
  "additionalProperties": false
}
```

## `read_article`

Extract article Markdown, attribution and completeness warnings.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "selector": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    },
    "format": {
      "enum": [
        "markdown",
        "json"
      ]
    },
    "fallback": {
      "type": "boolean"
    },
    "paywallPatterns": {
      "type": "array",
      "maxItems": 50,
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 200
      }
    },
    "url": {
      "type": "string",
      "format": "uri",
      "maxLength": 8192
    }
  },
  "required": [],
  "additionalProperties": false,
  "anyOf": [
    {
      "required": [
        "tabId"
      ]
    },
    {
      "required": [
        "url"
      ]
    }
  ]
}
```

## `extract_component`

Extract a selected component structure, visual styles and accessibility.

Mode: read. Automatic retry eligible: true.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "selector": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    },
    "includeStyles": {
      "type": "boolean"
    },
    "includeScreenshot": {
      "type": "boolean"
    }
  },
  "required": [
    "tabId",
    "selector"
  ],
  "additionalProperties": false
}
```

## `capture_animation`

Observe bounded animation metadata, style samples and mutations around a trigger.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "selector": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    },
    "trigger": {
      "type": "object",
      "properties": {
        "type": {
          "enum": [
            "click",
            "hover",
            "focus",
            "key"
          ]
        },
        "selector": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "keys": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "key": {
          "type": "string"
        }
      },
      "required": [
        "type"
      ],
      "additionalProperties": false
    },
    "durationMs": {
      "type": "integer",
      "minimum": 100,
      "maximum": 5000
    },
    "capture": {
      "type": "array",
      "items": {
        "enum": [
          "frames",
          "computedStyles",
          "domMutations",
          "animations"
        ]
      }
    },
    "filmstrip": {
      "type": "boolean"
    }
  },
  "required": [
    "tabId",
    "selector"
  ],
  "additionalProperties": false,
  "allOf": [
    {
      "if": {
        "properties": {
          "filmstrip": {
            "const": true
          }
        },
        "required": [
          "filmstrip"
        ]
      },
      "then": {
        "required": [
          "capture"
        ],
        "properties": {
          "capture": {
            "contains": {
              "const": "frames"
            }
          }
        }
      }
    }
  ]
}
```

## `start_observation`

Start a bounded observation bound to a tab and its approved origin.

Mode: observe. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "streams": {
      "type": "array",
      "items": {
        "enum": [
          "dom",
          "network",
          "console",
          "animation",
          "interaction",
          "navigation"
        ]
      },
      "uniqueItems": true
    },
    "durationMs": {
      "type": "integer",
      "minimum": 100,
      "maximum": 5000
    },
    "maxEvents": {
      "type": "integer",
      "minimum": 1,
      "maximum": 1000
    }
  },
  "required": [
    "tabId"
  ],
  "additionalProperties": false
}
```

## `get_observation`

Read an observation using its opaque handle.

Mode: observe. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "observationId": {
      "type": "string",
      "minLength": 1
    }
  },
  "required": [
    "observationId"
  ],
  "additionalProperties": false
}
```

## `stop_observation`

Stop an observation using its opaque handle.

Mode: observe. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "observationId": {
      "type": "string",
      "minLength": 1
    }
  },
  "required": [
    "observationId"
  ],
  "additionalProperties": false
}
```

## `get_browser_history`

Read the opt-in, bounded page timeline; reports when inactive.

Mode: read. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "lastSeconds": {
      "type": "integer",
      "minimum": 1,
      "maximum": 60
    },
    "streams": {
      "type": "array",
      "items": {
        "enum": [
          "dom",
          "network",
          "console",
          "animation",
          "interaction",
          "navigation"
        ]
      },
      "uniqueItems": true
    },
    "clear": {
      "type": "boolean"
    }
  },
  "required": [
    "tabId"
  ],
  "additionalProperties": false
}
```

## `record_workflow`

Record a bounded workflow without storing input values.

Mode: observe. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "tabId": {
      "type": "integer",
      "minimum": 0
    },
    "name": {
      "type": "string"
    },
    "description": {
      "type": "string"
    },
    "durationMs": {
      "type": "integer",
      "minimum": 100,
      "maximum": 300000,
      "default": 60000
    }
  },
  "required": [
    "tabId"
  ],
  "additionalProperties": false
}
```

## `stop_workflow`

Stop recording and retrieve a declarative workflow.

Mode: observe. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "observationId": {
      "type": "string",
      "minLength": 1
    }
  },
  "required": [
    "observationId"
  ],
  "additionalProperties": false
}
```

## `replay_workflow`

Replay or dry-run a validated declarative workflow through existing browser tools.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "workflow": {
      "type": "object"
    },
    "path": {
      "type": "string",
      "minLength": 1
    },
    "parameters": {
      "type": "object"
    },
    "dryRun": {
      "type": "boolean"
    }
  },
  "anyOf": [
    {
      "required": [
        "workflow"
      ]
    },
    {
      "required": [
        "path"
      ]
    }
  ],
  "additionalProperties": false
}
```

## `generate_tool_from_workflow`

Validate a local workflow; registration requires explicit approval.

Mode: write. Automatic retry eligible: false.

```json
{
  "type": "object",
  "properties": {
    "workflow": {
      "type": "object"
    },
    "path": {
      "type": "string",
      "minLength": 1
    },
    "approve": {
      "type": "boolean"
    }
  },
  "anyOf": [
    {
      "required": [
        "workflow"
      ]
    },
    {
      "required": [
        "path"
      ]
    }
  ],
  "additionalProperties": false
}
```
