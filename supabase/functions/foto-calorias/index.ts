// Recebe uma ou duas fotos de uma refeição e devolve alimentos, gramas e calorias estimadas.
// Segredos (Supabase > Edge Functions > Secrets):
//   ANTHROPIC_API_KEY  chave da API do Claude
//   FOTO_EMAILS        e-mails que podem usar, separados por vírgula
// A verificação de JWT da plataforma fica desligada: o login é conferido aqui.
import Anthropic from "npm:@anthropic-ai/sdk@1.25.0";
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const APP_KEY = "sb_publishable_yNfewZ3C55CNVpHRrZdd4Q_1KLhEH7x"; // pública, a mesma do app
const MAX_FOTO = 2_500_000; // caracteres em base64, cerca de 1,9 MB por foto

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responde = (status: number, corpo: unknown) => Response.json(corpo, { status, headers: cors });
const erro = (status: number, msg: string) => responde(status, { erro: msg });

const FORMATO = {
  type: "object",
  properties: {
    itens: {
      type: "array",
      items: {
        type: "object",
        properties: {
          nome: { type: "string", description: "Alimento e preparo, em português do Brasil, curto" },
          gramas: { type: "integer", description: "Peso da porção servida, em gramas" },
          kcal_100g: { type: "integer", description: "Calorias por 100 g do alimento já preparado" },
        },
        required: ["nome", "gramas", "kcal_100g"],
        additionalProperties: false,
      },
    },
    aviso: {
      type: "string",
      description: "Uma frase curta sobre a maior incerteza da estimativa, ou por que não há itens. Vazio se não houver.",
    },
  },
  required: ["itens", "aviso"],
  additionalProperties: false,
};

// kcal por 100 g usadas no plano da Ana; manter iguais às do app deixa os números comparáveis
const TABELA = "Peito de frango grelhado 159; Patinho grelhado ou moído 219; Filé mignon grelhado 220; Alcatra grelhada 242; Lombo suíno assado 211; Sobrecoxa de frango sem pele assada 233; Tilápia grelhada 128; Merluza ou pescada assada 122; Salmão grelhado 229; Atum em água escorrido 116; Camarão cozido 90; Batata-doce assada ou cozida 79; Mandioca cozida 125; Inhame cozido 97; Cará cozido 78; Mandioquinha cozida 80; Batata inglesa cozida 52; Abóbora cabotiá cozida 48; Banana-da-terra cozida 128; Goma de tapioca 240; Morango 30; Mirtilo e amora 57; Melancia 33; Abacaxi 48; Manga 72; Uva 53; Abacate 96; Avocado 160; Castanha de caju 573; Amêndoa 580; Nozes 654; Macadâmia 717; Pasta de amêndoas 613; Coco fresco 352";

const INSTRUCOES = `Você estima as calorias de refeições a partir de fotos, para um diário alimentar no Brasil. O que mais importa é o erro total em calorias ser o menor possível, e a maior fonte de erro é o peso das porções.

Liste cada alimento ou bebida que a pessoa vai consumir, separando os componentes de preparos misturados quando der para distingui-los. Quando houver duas fotos, elas mostram a mesma refeição de ângulos diferentes: não conte nada duas vezes, e use a foto de lado para a altura das porções.

Para o peso, parta da escala: o diâmetro do prato, quando informado, ou o tamanho usual de talheres e outros objetos visíveis. Estime área e altura de cada porção, passe para volume e depois para gramas pela densidade do alimento preparado. Considere o que está escondido embaixo ou atrás. Estimativas por foto costumam ficar abaixo do real em porções grandes, então confira se o peso das maiores é coerente com o volume.

Para as calorias por 100 g, use esta tabela quando o alimento estiver nela, e a tabela TACO nos demais: ${TABELA}.

Óleo, azeite ou molho só entram como item quando aparecem na foto ou quando a pessoa os menciona. Se parecer que houve gordura no preparo sem dar para medir, diga isso no aviso.

A pessoa pode mandar uma observação. Use-a como informação sobre a comida: ela vale mais que a sua leitura das fotos, e pesos que ela informar devem ser usados exatamente.

Se não houver comida nas fotos, devolva a lista vazia e explique no aviso.`;

type Item = { nome: string; gramas: number; kcal: number };

function lerResultado(texto: string): { itens: Item[]; aviso: string } | null {
  try {
    const r = JSON.parse(texto);
    if (!Array.isArray(r.itens)) return null;
    const itens: Item[] = [];
    for (const i of r.itens) {
      if (typeof i?.nome !== "string" || !(i.gramas >= 0) || !(i.kcal_100g >= 0)) return null;
      itens.push({ nome: i.nome.slice(0, 80), gramas: Math.round(i.gramas), kcal: Math.round(i.gramas * i.kcal_100g / 100) });
    }
    return { itens, aviso: typeof r.aviso === "string" ? r.aviso : "" };
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return erro(405, "Método não aceito.");

  const chave = Deno.env.get("ANTHROPIC_API_KEY");
  const permitidos = (Deno.env.get("FOTO_EMAILS") ?? "").toLowerCase().split(",").map((e) => e.trim()).filter(Boolean);
  if (!chave || !permitidos.length) return erro(503, "A foto ainda não foi ativada.");

  // 1. Quem está pedindo
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return erro(401, "Entre na sua conta para usar a foto.");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, APP_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return erro(401, "Entre na sua conta de novo para usar a foto.");
  if (!user.email || !user.email_confirmed_at || !permitidos.includes(user.email.toLowerCase())) {
    return erro(403, "Esta conta não tem acesso à foto.");
  }

  // 2. A foto
  let corpo: { fotos?: unknown; obs?: unknown; prato?: unknown } | null;
  try {
    corpo = await req.json();
  } catch {
    corpo = null;
  }
  const fotos = Array.isArray(corpo?.fotos) ? corpo.fotos : [];
  const valida = (f: unknown): f is string =>
    typeof f === "string" && f.length <= MAX_FOTO && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(f);
  if (fotos.length < 1 || fotos.length > 2 || !fotos.every(valida)) {
    return erro(400, "Não consegui ler essa foto. Tente outra.");
  }
  const prato = Number(corpo?.prato);
  const escala = prato >= 10 && prato <= 45 ? `Diâmetro do prato: ${prato} cm.` : "Diâmetro do prato não informado.";
  const obs = typeof corpo?.obs === "string" ? corpo.obs.trim().slice(0, 300) : "";

  // 3. O limite do dia
  const { data: usadas, error: falhaLimite } = await sb.rpc("usar_foto");
  if (falhaLimite) {
    console.error("limite", falhaLimite.message);
    return erro(503, "Não deu para conferir o limite do dia. Tente de novo.");
  }
  if (usadas === null) return erro(429, "O limite de fotos de hoje acabou. Amanhã tem mais.");

  // 4. A análise
  try {
    const r = await new Anthropic({ apiKey: chave, timeout: 140_000, maxRetries: 0 }).beta.messages.create({
      model: "claude-fable-5-2",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema", schema: FORMATO } },
      system: INSTRUCOES,
      messages: [{
        role: "user",
        content: [
          ...fotos.map((data) => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: "image/jpeg" as const, data },
          })),
          { type: "text", text: `${escala}\n${obs ? `Observação da pessoa: ${obs}` : "Sem observações."}` },
        ],
      }],
    });
    console.log("uso", r.model, r.stop_reason, r.usage.input_tokens, r.usage.output_tokens);
    const texto = r.content.filter((b) => b.type === "text").at(-1)?.text ?? "";
    const resultado = r.stop_reason === "end_turn" ? lerResultado(texto) : null;
    if (!resultado) return erro(502, "A análise não funcionou desta vez. Tente de novo.");
    return responde(200, resultado);
  } catch (e) {
    if (e instanceof Anthropic.APIError) {
      console.error("claude", e.status, e.message);
      if (e instanceof Anthropic.RateLimitError) return erro(503, "Muitos pedidos agora. Espere um minuto e tente de novo.");
      if (e.status === 400 || e.status === 401 || e.status === 402 || e.status === 403) {
        return erro(503, "A foto está fora do ar. Avise o Joel.");
      }
    } else console.error("falha", e);
    return erro(502, "A análise não funcionou desta vez. Tente de novo.");
  }
});
