import { z } from "zod";
import {
  getTokenInfo,
  listAccounts,
  getOtp,
  findAccountByName,
  listGroups,
  addAccount,
} from "./client.js";

const accountShape = z.object({
  id: z.uuid(),
  name: z.string(),
  issuerDomain: z.string().nullable(),
});

const groupShape = z.object({
  id: z.uuid(),
  name: z.string(),
});

const listAccountsOutput = z.object({
  error: z.string().optional(),
  accounts: z.array(accountShape).optional(),
});

const getOtpOutput = z.object({
  error: z.string().optional(),
  name: z.string().optional(),
  code: z.string().optional(),
  length: z.number().int(),
  remainingSeconds: z.number().int().optional(),
  multipleMatches: z.array(accountShape).optional(),
});

const whoamiOutput = z.object({
  error: z.string().optional(),
  tokenName: z.string().optional(),
  businessName: z.string().optional(),
  scopedGroups: z.array(groupShape).optional(),
  expiresAt: z.string().nullable().optional(),
  accountCount: z.number().int(),
});

const listGroupsOutput = z.object({
  groups: z.array(groupShape),
});

const addAccountOutput = z.object({
  error: z.string().optional(),
  id: z.uuid().optional(),
  name: z.string().optional(),
  issuerDomain: z.string().nullable().optional(),
  groups: z.array(groupShape).optional(),
});

const readTool = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const writeTool = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

export const toolDefinitions = {
  list_accounts: {
    title: "List 2FA Accounts",
    annotations: readTool,
    description:
      "Returns all 2FA accounts accessible to this token. Use this to see what accounts are available before requesting an OTP code. Each account includes: id (UUID for get_otp), name, and issuerDomain. Returns an empty list if no accounts are accessible.",
    inputSchema: z.object({}),
    outputSchema: listAccountsOutput,
  },
  get_otp: {
    title: "Get 2FA Code",
    annotations: writeTool,
    description:
      "Generates a 2FA code (time-based, or the next counter-based code) for a specific account. REQUIRED: Provide either account_id OR account_name (at least one must be specified). Returns name, code, length and remainingSeconds, the seconds until the code changes: if you need a fresh code, wait that long instead of calling again. Errors: Returns 'No account found' if the name doesn't match any account. Returns 'Multiple accounts match' with a list of matches in the 'multipleMatches' field if the name is ambiguous - use the returned account_id to retry.",
    inputSchema: z.object({
      account_id: z
        .uuid()
        .optional()
        .describe(
          "UUID of the account. Use this for exact matching, especially after resolving ambiguous name matches."
        ),
      account_name: z
        .string()
        .optional()
        .describe(
          "Account name to search for (case-insensitive partial match). If no account name matches, issuer domains are searched instead. If multiple accounts match, returns a list to choose from."
        ),
    }),
    outputSchema: getOtpOutput,
  },
  whoami: {
    title: "Get Token Details",
    annotations: readTool,
    description:
      "Returns information about the current token and what it has access to, including the business name, token name, scoped groups, account count, and expiration date.",
    inputSchema: z.object({}),
    outputSchema: whoamiOutput,
  },
  list_groups: {
    title: "List Groups",
    annotations: readTool,
    description:
      "Returns the groups this token can add accounts to: groups its team member owns or is a group admin of, and only the token's own groups if it is limited to some. Each group includes: id (UUID for add_account's group_ids) and name. Call this before add_account. Returns an empty list if there are none.",
    inputSchema: z.object({}),
    outputSchema: listGroupsOutput,
  },
  add_account: {
    title: "Add 2FA Account",
    annotations: writeTool,
    description:
      "Adds one shared 2FA account from its secret and puts it in the chosen groups. Call list_groups first: only groups from list_groups are accepted, and a token limited to groups must put the account in at least one of them. All or nothing: if any input or group id is refused, nothing is added. Returns the new account's id, name, issuerDomain and groups, never a code: call get_otp with the id to read one. Errors start with a code, for example GROUP_REQUIRED or SECRET_INVALID.",
    inputSchema: z.object({
      secret: z
        .string()
        .describe(
          "The 2FA secret: a Base32 key, or an otpauth:// link from the setup QR code. One account per call: a Google Authenticator export link (otpauth-migration://) is refused."
        ),
      name: z
        .string()
        .optional()
        .describe(
          "Name for the account, usually the service it signs in to. Required unless secret is an otpauth:// link with an issuer or label."
        ),
      issuer_domain: z
        .string()
        .optional()
        .describe(
          "Optional domain of the service, for example github.com. Looked up from the name when left out."
        ),
      description: z
        .string()
        .optional()
        .describe("Optional notes about the account."),
      group_ids: z
        .array(z.uuid())
        .optional()
        .describe(
          "Ids of the groups to add the account to, from list_groups. Optional for an unscoped token; at least one for a token limited to groups. Each id once."
        ),
    }),
    outputSchema: addAccountOutput,
  },
};

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
};

function result(payload: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

export async function handleListAccounts(): Promise<ToolResult> {
  const accounts = await listAccounts();

  return result({
    accounts: accounts.map((acc) => ({
      id: acc.id,
      name: acc.name,
      issuerDomain: acc.issuerDomain ?? null,
    })),
  });
}

export async function handleGetOtp(args: {
  account_id?: string;
  account_name?: string;
}): Promise<ToolResult> {
  const { account_id, account_name } = args;

  if (!account_id && !account_name) {
    return result({
      error: "Either account_id or account_name must be provided",
      length: 0,
    });
  }

  let targetAccountId: string;

  if (account_id) {
    targetAccountId = account_id;
  } else {
    const matches = await findAccountByName(account_name!);

    if (matches.length === 0) {
      return result({
        error: `No account found matching '${account_name}'. Use list_accounts to see available accounts.`,
        length: 0,
      });
    }

    if (matches.length > 1) {
      return result({
        error: `Multiple accounts match '${account_name}'. Please be more specific or use account_id.`,
        length: 0,
        multipleMatches: matches.map((a) => ({
          id: a.id,
          name: a.name,
          issuerDomain: a.issuerDomain ?? null,
        })),
      });
    }

    targetAccountId = matches[0].id;
  }

  const otp = await getOtp(targetAccountId);

  return result({
    name: otp.name,
    code: otp.code,
    length: otp.length,
    remainingSeconds: otp.remainingSeconds,
  });
}

export async function handleWhoami(): Promise<ToolResult> {
  const info = await getTokenInfo();

  return result({
    tokenName: info.tokenName,
    businessName: info.businessName,
    scopedGroups: (info.scopedGroups ?? []).map((g) => ({
      id: g.id,
      name: g.name,
    })),
    expiresAt: info.expiresAt ?? null,
    accountCount: info.accountCount,
  });
}

export async function handleListGroups(): Promise<ToolResult> {
  const groups = await listGroups();

  return result({
    groups: groups.map((g) => ({
      id: g.id,
      name: g.name,
    })),
  });
}

export async function handleAddAccount(args: {
  secret: string;
  name?: string;
  issuer_domain?: string;
  description?: string;
  group_ids?: string[];
}): Promise<ToolResult> {
  const account = await addAccount({
    secret: args.secret,
    name: args.name,
    issuerDomain: args.issuer_domain,
    description: args.description,
    groupIds: args.group_ids,
  });

  return result({
    id: account.id,
    name: account.name,
    issuerDomain: account.issuerDomain ?? null,
    groups: (account.groups ?? []).map((g) => ({
      id: g.id,
      name: g.name,
    })),
  });
}
