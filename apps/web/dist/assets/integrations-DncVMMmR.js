import{j as e,L as V,m as pe,r as p,b as C}from"./react-BMyjw0e5.js";import{a as fe,u as U,c as ge}from"./query-t20GJYLy.js";import{c as Z,v as T,ab as N,o as he,q as $e,i as q,P as xe,w as ve,n as L,a5 as be,a3 as ke,z,E as Y,l as O,x as X,Q as _e,N as ye,B as _,k as E,t as ee,a6 as J,p as ae,af as je,ah as te,C as ne,a as se,ae as Ne,M as re,F as R,I as K,S as Ce,g as M}from"./index-Bqerlq9x.js";import{C as oe}from"./code-xml-DOGu_HaF.js";import{S as we}from"./shield-check-C28awK6G.js";import{S as Pe}from"./send-BgB4p7tX.js";import{C as Re}from"./chevron-down-fFlszqA_.js";import{D as ie}from"./download-3_iBaPWT.js";import{K as Te}from"./key-round-B1ebsx3o.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const Ee=Z("FileCode2",[["path",{d:"M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4",key:"1pf5j1"}],["path",{d:"M14 2v4a2 2 0 0 0 2 2h4",key:"tnqrlb"}],["path",{d:"m5 12-3 3 3 3",key:"oke12k"}],["path",{d:"m9 18 3-3-3-3",key:"112psh"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const Se=Z("Link2",[["path",{d:"M9 17H7A5 5 0 0 1 7 7h2",key:"8i5ue5"}],["path",{d:"M15 7h2a5 5 0 1 1 0 10h-2",key:"1b9ql8"}],["line",{x1:"8",x2:"16",y1:"12",y2:"12",key:"1jonct"}]]),Ie=`<?php
/**
 * PayTracking — envio de vendas do checkout próprio (paytracking.php)
 * ============================================================================
 * Arquivo INDEPENDENTE: pode ficar junto com o paytrack_dispatch.php antigo sem
 * interferir nele. Tudo aqui tem nome próprio — namespace PayTracking, constantes
 * PAYTRACKING_* e log em logs/paytracking.log — então nada é redeclarado nem
 * sobrescrito, e cada arquivo envia para a sua própria plataforma.
 *
 * Gerado pelo painel (Integrações → Checkout próprio) com a URL, o token e o
 * segredo desta integração já preenchidos. Guarde-o como segredo: não publique
 * em repositório público.
 *
 * COMO USAR (no webhook do seu gateway — EFI, Woovi…):
 *
 *   require_once __DIR__ . '/paytracking.php';
 *
 *   // PIX/boleto gerado → venda PENDENTE (não vira Purchase)
 *   \\PayTracking\\Checkout::pixGerado($transacao, 'efi');
 *
 *   // PIX pago → venda APROVADA → Purchase na Meta (com order bumps)
 *   \\PayTracking\\Checkout::pagamentoAprovado($transacao, $pdo, 'efi');
 *
 *   // estorno / chargeback / cancelamento
 *   \\PayTracking\\Checkout::reembolso($transacao, 'efi');
 *
 * $transacao é a linha da sua tabela \`transacoes\` (id, produto_id, descricao,
 * valor, nome, sobrenome, email, telefone, cpf, cidade, estado, cep, device_ip,
 * user_agent, tracking_parameters…). Os nomes alternativos mais comuns também
 * são aceitos (transaction_id, product_id, amount, email…).
 *
 * GARANTIAS
 *   - Nunca lança exceção nem interrompe o checkout: retorna true/false e
 *     registra o motivo em logs/paytracking.log (sem token, segredo ou dados
 *     pessoais).
 *   - Reenvio é seguro: o PayTracking descarta duplicados, e o Purchase usa o
 *     MESMO event_id do Pixel e do paytrack_dispatch.php antigo — se os dois
 *     sistemas enviarem, a Meta conta uma venda só.
 *   - Cada envio é assinado (HMAC-SHA256 com carimbo de tempo): um POST forjado
 *     ou repetido depois de 5 minutos é recusado.
 *   - Falha de rede ou instabilidade (5xx/429): tenta de novo rapidamente, com
 *     limite de tempo para não segurar o webhook do gateway.
 *
 * Requer PHP 7.4+ (cURL recomendado; sem cURL usa as funções de stream do PHP).
 * ============================================================================
 */

declare(strict_types=1);

namespace PayTracking;

if (!class_exists(__NAMESPACE__ . '\\\\Checkout', false)) {

    final class Checkout
    {
        // >>> Preenchidos pelo painel. Também podem vir de constantes ou variáveis
        // de ambiente PAYTRACKING_URL, PAYTRACKING_TOKEN e PAYTRACKING_SECRET. <<<
        private const URL = '__PAYTRACKING_URL__';
        private const TOKEN = '__PAYTRACKING_TOKEN__';
        private const SECRET = '__PAYTRACKING_SECRET__';

        private const VERSION = '2.0.0';

        /** @var array<string, mixed> */
        private static $config = [];

        /** @var array<string, mixed> */
        private static $last = [];

        /**
         * Ajustes opcionais, ex.:
         *   Checkout::configurar(['log_dir' => '/caminho/logs', 'tabela_bumps' => 'transacoes_adicionais']);
         *
         * @param array<string, mixed> $c url, token, secret, timeout, connect_timeout, tentativas,
         *                                log_dir, tabela_bumps, moeda
         */
        public static function configurar(array $c): void
        {
            self::$config = array_replace(self::$config, $c);
        }

        /** PIX/boleto gerado: registra a venda como pendente (não gera Purchase). */
        public static function pixGerado(array $transacao, string $gateway = 'checkout'): bool
        {
            return self::guard(function () use ($transacao, $gateway) {
                $tracking = self::tracking($transacao);
                $eventId = self::first($tracking, ['initiate_checkout_event_id', 'initiateCheckoutEventId', 'ic_event_id', 'event_id', 'meta_event_id'], '');
                return self::enviar(self::payload($transacao, $gateway, 'sale.pending', 'pending', $tracking, null, $eventId));
            });
        }

        /** Pagamento confirmado pelo gateway: vira Purchase na Meta. $pdo (opcional) carrega os order bumps. */
        public static function pagamentoAprovado(array $transacao, $pdo = null, string $gateway = 'checkout'): bool
        {
            return self::guard(function () use ($transacao, $pdo, $gateway) {
                $tracking = self::tracking($transacao);
                // mesmo event_id do Pixel (salvo pelo checkout) e do paytrack_dispatch.php antigo
                $eventId = self::first($tracking, ['purchase_event_id', 'purchaseEventId', 'meta_purchase_event_id', 'meta_event_id', 'event_id'], '');
                if ($eventId === '') {
                    $eventId = 'purchase_' . self::transactionId($transacao);
                }
                return self::enviar(self::payload($transacao, $gateway, 'sale.approved', 'paid', $tracking, $pdo, $eventId));
            });
        }

        /** Estorno: a venda sai da receita e (se o pixel estiver configurado) a Meta recebe "Refund". */
        public static function reembolso(array $transacao, string $gateway = 'checkout'): bool
        {
            return self::guard(function () use ($transacao, $gateway) {
                return self::enviar(self::payload($transacao, $gateway, 'sale.refunded', 'refunded', self::tracking($transacao), null, ''));
            });
        }

        /** Chargeback (contestação no cartão). */
        public static function chargeback(array $transacao, string $gateway = 'checkout'): bool
        {
            return self::guard(function () use ($transacao, $gateway) {
                return self::enviar(self::payload($transacao, $gateway, 'sale.chargeback', 'chargeback', self::tracking($transacao), null, ''));
            });
        }

        /** PIX expirado / pedido cancelado antes do pagamento. */
        public static function cancelado(array $transacao, string $gateway = 'checkout'): bool
        {
            return self::guard(function () use ($transacao, $gateway) {
                return self::enviar(self::payload($transacao, $gateway, 'sale.canceled', 'canceled', self::tracking($transacao), null, ''));
            });
        }

        /**
         * Envio de baixo nível: aceita o mesmo formato JSON do webhook de checkout próprio.
         *
         * @param array<string, mixed> $payload
         */
        public static function enviar(array $payload): bool
        {
            return self::transmit($payload, []);
        }

        /**
         * Testa URL, token e segredo SEM registrar venda nem enviar nada à Meta.
         *
         * @return array{ok: bool, http: int, mensagem: string, resposta: array}
         */
        public static function testarConexao(): array
        {
            $ok = self::transmit(['event' => 'connection_test', 'transaction_id' => 'teste-de-conexao'], ['X-Paytrack-Test: 1']);
            $r = self::$last + ['http' => 0, 'resposta' => [], 'erro' => ''];
            $resp = is_array($r['resposta']) ? $r['resposta'] : [];
            if ($ok) {
                $msg = 'Conexão OK: URL e token válidos';
                $msg .= ($resp['signature'] ?? '') === 'valid' ? ', assinatura válida' : ' (sem segredo de assinatura configurado no PayTracking)';
                $msg .= isset($resp['sendToMeta']) && $resp['sendToMeta'] === false ? ' · integração em modo sombra' : '';
                $msg .= '. Nenhum evento foi enviado à Meta.';
            } elseif ((int) $r['http'] === 401) {
                $reason = (string) ($resp['reason'] ?? '');
                $msg = $reason === 'signature_mismatch' || $reason === 'missing_signature'
                    ? 'Segredo de assinatura diferente do configurado no PayTracking.'
                    : 'Token inválido ou integração pausada no PayTracking.';
            } elseif ((int) $r['http'] === 404) {
                $msg = 'URL não encontrada: use https://SEU-DOMINIO/api/webhook.php.';
            } elseif ((int) $r['http'] === 0) {
                $msg = 'Sem conexão com o PayTracking: ' . ($r['erro'] !== '' ? $r['erro'] : 'verifique a URL.');
            } else {
                $msg = 'O PayTracking respondeu HTTP ' . $r['http'] . '.';
            }
            return ['ok' => $ok, 'http' => (int) $r['http'], 'mensagem' => $msg, 'resposta' => $resp];
        }

        /** @param array<int, string> $extraHeaders */
        private static function transmit(array $payload, array $extraHeaders): bool
        {
            return self::guard(function () use ($payload, $extraHeaders) {
                self::$last = ['ok' => false, 'http' => 0, 'resposta' => [], 'erro' => 'não enviado', 'correlation_id' => null];
                $cfg = self::cfg();
                $tx = (string) ($payload['transaction_id'] ?? '');
                $ev = (string) ($payload['event'] ?? '');
                if ($cfg['token'] === '' || strpos($cfg['token'], '__PAYTRACKING') === 0 || strpos($cfg['token'], 'itk_cole') === 0) {
                    self::log('ERRO', $ev, $tx, 0, 'token não configurado em paytracking.php');
                    return false;
                }
                if ($cfg['url'] === '' || strpos($cfg['url'], '__PAYTRACKING') === 0) {
                    self::log('ERRO', $ev, $tx, 0, 'URL não configurada em paytracking.php');
                    return false;
                }
                $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
                if ($body === false) {
                    self::log('ERRO', $ev, $tx, 0, 'falha ao montar o JSON: ' . json_last_error_msg());
                    return false;
                }
                $headers = [
                    'Content-Type: application/json',
                    'Accept: application/json',
                    'Authorization: Bearer ' . $cfg['token'],
                    'User-Agent: PayTracking-PHP/' . self::VERSION . ' (+checkout-proprio)',
                    'Expect:',
                ];
                foreach ($extraHeaders as $h) {
                    $headers[] = $h;
                }
                if ($cfg['secret'] !== '') {
                    $ts = (string) time();
                    $headers[] = 'X-Paytrack-Timestamp: ' . $ts;
                    $headers[] = 'X-Paytrack-Signature: sha256=' . hash_hmac('sha256', $ts . '.' . $body, $cfg['secret']);
                }

                $started = microtime(true);
                $tries = max(1, (int) $cfg['tentativas']);
                $res = ['http' => 0, 'body' => '', 'error' => ''];
                for ($i = 1; $i <= $tries; $i++) {
                    $res = self::post($cfg, $headers, $body);
                    $retryable = $res['http'] === 0 || $res['http'] === 429 || $res['http'] >= 500;
                    // não segura o webhook do gateway por muito tempo
                    if (!$retryable || $i === $tries || microtime(true) - $started > 9.0) {
                        break;
                    }
                    usleep((int) (250000 * (2 ** ($i - 1)) + random_int(0, 150000)));
                }

                $json = json_decode((string) $res['body'], true);
                $json = is_array($json) ? $json : [];
                $ok = $res['http'] >= 200 && $res['http'] < 300;
                self::$last = [
                    'ok' => $ok,
                    'http' => $res['http'],
                    'resposta' => $json,
                    'erro' => $res['error'],
                    'correlation_id' => $json['correlationId'] ?? null,
                ];
                $motivo = $ok
                    ? (!empty($json['duplicate']) ? 'duplicado (já recebido)' : (string) ($json['status'] ?? 'processado')) . (!empty($json['shadow']) ? ' · modo sombra' : '')
                    : trim(($res['error'] !== '' ? $res['error'] . ' ' : '') . (string) ($json['error'] ?? '') . (isset($json['reason']) ? ' (' . $json['reason'] . ')' : ''));
                self::log($ok ? 'OK' : 'ERRO', $ev, $tx, $res['http'], $motivo, $json['correlationId'] ?? null);
                return $ok;
            });
        }

        /** Detalhes do último envio (http, resposta, correlation_id) — útil para depurar. */
        public static function ultimoResultado(): array
        {
            return self::$last;
        }

        // ------------------------------------------------------------------ montagem

        /** @return array<string, mixed> */
        private static function payload(array $t, string $gateway, string $event, string $status, array $tracking, $pdo, string $eventId): array
        {
            $cfg = self::cfg();
            $transactionId = self::transactionId($t);
            $productId = (string) self::first($t, ['produto_id', 'product_id', 'produtoId', 'productId'], '');
            $productName = (string) self::first($t, ['descricao', 'produto_nome', 'product_name', 'nome_produto'], '');
            $amount = self::money(self::first($t, ['valor', 'amount', 'value', 'total', 'valor_total'], null));
            $currency = strtoupper((string) self::first($t, ['moeda', 'currency'], $cfg['moeda']));

            $products = [];
            if ($productId !== '' || $productName !== '') {
                $products[] = ['id' => $productId, 'name' => $productName, 'quantity' => 1, 'price' => $amount];
            }
            if ($pdo instanceof \\PDO && $transactionId !== '') {
                foreach (self::bumps($pdo, $transactionId) as $b) {
                    $products[] = $b;
                }
            }

            $fbp = self::first($tracking, ['fbp', '_fbp', 'fb_fbp'], self::first($t, ['fbp'], null));
            $fbc = self::first($tracking, ['fbc', '_fbc', 'fb_fbc'], self::first($t, ['fbc'], null));
            $fbclid = self::first($tracking, ['fbclid', 'fb_click_id'], self::first($t, ['fbclid'], null));
            if ((!is_string($fbc) || $fbc === '') && is_string($fbclid) && $fbclid !== '') {
                // data do clique ≈ criação da transação (estável entre reenvios)
                $created = isset($t['created_at']) ? strtotime((string) $t['created_at']) : false;
                $fbc = 'fb.1.' . (($created ?: time()) * 1000) . '.' . $fbclid;
            }
            $externalId = self::first($tracking, ['external_id', 'pt_xid', 'xid'], null);

            $url = (string) self::first($tracking, ['event_source_url', 'page_url', 'url'], '');
            if ($url === '' && $productId !== '' && !empty($_SERVER['HTTP_HOST'])) {
                $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
                $url = ($https ? 'https' : 'http') . '://' . $_SERVER['HTTP_HOST'] . '/views/checkout.php?produto_id=' . rawurlencode($productId);
            }

            $first = self::first($t, ['nome', 'first_name'], null);
            $last = self::first($t, ['sobrenome', 'last_name'], null);
            $full = trim((string) self::first($t, ['nome_completo', 'name', 'customer_name'], trim((string) $first . ' ' . (string) $last)));
            if ((!$first || !$last) && $full !== '') {
                $parts = preg_split('/\\s+/', $full) ?: [];
                $first = $first ?: ($parts[0] ?? null);
                $last = $last ?: (count($parts) > 1 ? implode(' ', array_slice($parts, 1)) : null);
            }

            $ip = self::first($t, ['device_ip', 'ip', 'client_ip', 'user_ip'], null);
            // X-Forwarded-For pode trazer "comprador, proxy1, proxy2": o primeiro é o do comprador
            if (is_string($ip) && strpos($ip, ',') !== false) {
                $ip = trim(explode(',', $ip)[0]);
            }
            $ua = self::first($t, ['user_agent', 'client_user_agent'], null);

            return [
                'event' => $event,
                'status' => $status,
                'payment_status' => $status,
                'payment_method' => (string) self::first($t, ['metodo_pagamento', 'payment_method'], 'pix'),
                'gateway' => $gateway,
                'transaction_id' => $transactionId,
                'value' => $amount,
                'currency' => $currency !== '' ? $currency : 'BRL',
                'event_source_url' => $url,
                'product_id' => $productId,
                'product_name' => $productName,
                'products' => $products,
                'customer' => [
                    'first_name' => $first,
                    'last_name' => $last,
                    'name' => $full !== '' ? $full : null,
                    'email' => self::first($t, ['email', 'customer_email'], null),
                    'phone' => self::first($t, ['telefone', 'phone', 'celular'], null),
                    'document' => self::first($t, ['cpf', 'document', 'cnpj'], null),
                    'city' => self::first($t, ['cidade', 'city'], null),
                    'state' => self::first($t, ['estado', 'state', 'uf'], null),
                    'zip' => self::first($t, ['cep', 'zip'], null),
                    'country' => (string) self::first($t, ['pais', 'country'], 'BR'),
                    'external_id' => $externalId,
                ],
                'tracking' => [
                    'event_id' => $eventId !== '' ? $eventId : null,
                    'purchase_event_id' => $status === 'paid' && $eventId !== '' ? $eventId : null,
                    'external_id' => $externalId,
                    'pt_xid' => $externalId,
                    'fbp' => $fbp ?: null,
                    'fbc' => $fbc ?: null,
                    'fbclid' => $fbclid ?: null,
                    'utm_source' => self::first($tracking, ['utm_source'], null),
                    'utm_medium' => self::first($tracking, ['utm_medium'], null),
                    'utm_campaign' => self::first($tracking, ['utm_campaign'], null),
                    'utm_content' => self::first($tracking, ['utm_content'], null),
                    'utm_term' => self::first($tracking, ['utm_term'], null),
                    'utm_id' => self::first($tracking, ['utm_id', 'utmify_id'], null),
                    'client_ip_address' => $ip,
                    'client_user_agent' => $ua,
                ],
            ];
        }

        /** @return array<int, array<string, mixed>> */
        private static function bumps(\\PDO $pdo, string $transactionId): array
        {
            $table = (string) self::cfg()['tabela_bumps'];
            if ($table === '' || !preg_match('/^[A-Za-z0-9_]+$/', $table)) {
                return [];
            }
            try {
                $st = $pdo->prepare("SELECT produto_id, nome, preco FROM {$table} WHERE transacao_id = ?");
                $st->execute([$transactionId]);
                $out = [];
                foreach ($st->fetchAll(\\PDO::FETCH_ASSOC) as $b) {
                    $out[] = [
                        'id' => (string) ($b['produto_id'] ?? ''),
                        'name' => (string) ($b['nome'] ?? 'Bump'),
                        'quantity' => 1,
                        'price' => self::money($b['preco'] ?? null),
                    ];
                }
                return $out;
            } catch (\\Throwable $e) {
                self::log('AVISO', 'bumps', $transactionId, 0, 'não foi possível ler os order bumps: ' . $e->getMessage());
                return [];
            }
        }

        /** tracking_parameters do checkout (JSON ou array) + campos de rastreio soltos na transação. */
        private static function tracking(array $t): array
        {
            $tp = $t['tracking_parameters'] ?? ($t['tracking'] ?? []);
            if (is_string($tp) && trim($tp) !== '') {
                $decoded = json_decode($tp, true);
                $tp = is_array($decoded) ? $decoded : [];
            }
            $tp = is_array($tp) ? $tp : [];
            foreach (['fbp', 'fbc', 'fbclid', 'external_id', 'pt_xid', 'event_id', 'purchase_event_id', 'initiate_checkout_event_id', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id'] as $k) {
                if ((!isset($tp[$k]) || $tp[$k] === '') && isset($t[$k]) && $t[$k] !== '') {
                    $tp[$k] = $t[$k];
                }
            }
            return $tp;
        }

        private static function transactionId(array $t): string
        {
            return trim((string) self::first($t, ['id', 'transaction_id', 'transacao_id', 'pedido_id', 'txid'], ''));
        }

        /** Valor em reais com 2 casas (aceita "197,00", "197.00", 197). */
        private static function money($v): ?float
        {
            if ($v === null || $v === '') {
                return null;
            }
            if (is_string($v)) {
                $v = trim($v);
                if (preg_match('/^\\d{1,3}(\\.\\d{3})+,\\d+$/', $v)) {
                    $v = str_replace(['.', ','], ['', '.'], $v); // 1.234,56
                } elseif (strpos($v, ',') !== false && strpos($v, '.') === false) {
                    $v = str_replace(',', '.', $v); // 197,00
                }
            }
            return is_numeric($v) ? round((float) $v, 2) : null;
        }

        /** Primeiro valor não vazio entre aliases. */
        private static function first(array $src, array $keys, $default)
        {
            foreach ($keys as $k) {
                if (array_key_exists($k, $src) && $src[$k] !== null && $src[$k] !== '') {
                    return $src[$k];
                }
            }
            return $default;
        }

        // ------------------------------------------------------------------ transporte

        /** @return array{http:int, body:string, error:string} */
        private static function post(array $cfg, array $headers, string $body): array
        {
            if (function_exists('curl_init')) {
                $ch = curl_init($cfg['url']);
                curl_setopt_array($ch, [
                    CURLOPT_POST => true,
                    CURLOPT_POSTFIELDS => $body,
                    CURLOPT_HTTPHEADER => $headers,
                    CURLOPT_RETURNTRANSFER => true,
                    CURLOPT_TIMEOUT => (int) $cfg['timeout'],
                    CURLOPT_CONNECTTIMEOUT => (int) $cfg['connect_timeout'],
                    CURLOPT_TCP_NODELAY => true,
                    CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,
                    CURLOPT_FOLLOWLOCATION => false,
                ]);
                $resp = curl_exec($ch);
                $http = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
                $err = curl_error($ch);
                curl_close($ch);
                return ['http' => $resp === false ? 0 : $http, 'body' => is_string($resp) ? $resp : '', 'error' => $resp === false ? $err : ''];
            }
            $ctx = stream_context_create(['http' => [
                'method' => 'POST',
                'header' => implode("\\r\\n", array_filter($headers, function ($h) { return $h !== 'Expect:'; })),
                'content' => $body,
                'timeout' => (float) $cfg['timeout'],
                'ignore_errors' => true,
            ]]);
            $resp = @file_get_contents($cfg['url'], false, $ctx);
            $http = 0;
            foreach ($http_response_header ?? [] as $line) {
                if (preg_match('#^HTTP/\\S+\\s+(\\d{3})#', $line, $m)) {
                    $http = (int) $m[1];
                }
            }
            return ['http' => $resp === false ? 0 : $http, 'body' => is_string($resp) ? $resp : '', 'error' => $resp === false ? 'falha de conexão' : ''];
        }

        // ------------------------------------------------------------------ apoio

        /** @return array<string, mixed> */
        private static function cfg(): array
        {
            $pick = function (string $name, string $fallback): string {
                if (defined($name)) {
                    return (string) constant($name);
                }
                $env = getenv($name);
                return $env !== false && $env !== '' ? $env : $fallback;
            };
            return array_replace([
                'url' => $pick('PAYTRACKING_URL', self::URL),
                'token' => $pick('PAYTRACKING_TOKEN', self::TOKEN),
                'secret' => $pick('PAYTRACKING_SECRET', self::SECRET),
                'timeout' => 6,
                'connect_timeout' => 3,
                'tentativas' => 3,
                'log_dir' => __DIR__ . '/../logs',
                'tabela_bumps' => 'transacoes_adicionais',
                'moeda' => 'BRL',
            ], self::$config);
        }

        private static function log(string $level, string $event, string $tx, int $http, string $msg, ?string $correlationId = null): void
        {
            try {
                $dir = (string) self::cfg()['log_dir'];
                if (!is_dir($dir)) {
                    @mkdir($dir, 0755, true);
                }
                $line = sprintf('[%s] %s %s tx=%s http=%d%s %s', date('Y-m-d H:i:s'), $level, $event, $tx, $http,
                    $correlationId ? ' id=' . $correlationId : '', $msg);
                @file_put_contents($dir . '/paytracking.log', $line . "\\n", FILE_APPEND | LOCK_EX);
            } catch (\\Throwable $e) {
                // log nunca derruba o checkout
            }
        }

        /** Executa sem nunca deixar escapar exceção para o checkout. */
        private static function guard(callable $fn): bool
        {
            try {
                return (bool) $fn();
            } catch (\\Throwable $e) {
                self::log('ERRO', 'interno', '', 0, get_class($e) . ': ' . $e->getMessage());
                return false;
            }
        }
    }
}
`,I=t=>t.replace(/\\/g,"\\\\").replace(/'/g,"\\'");function ce(t){return Ie.split("__PAYTRACKING_URL__").join(I(t.webhookUrl)).split("__PAYTRACKING_TOKEN__").join(I(t.token||"itk_cole_seu_token_aqui")).split("__PAYTRACKING_SECRET__").join(I(t.secret||""))}function le(t,n,o="application/x-php"){const s=URL.createObjectURL(new Blob([n],{type:`${o};charset=utf-8`})),r=document.createElement("a");r.href=s,r.download=t,document.body.appendChild(r),r.click(),r.remove(),setTimeout(()=>URL.revokeObjectURL(s),1e3)}const de=t=>`${new URL(t).origin}/api/webhook.php`,Ae="utm_source=FB&utm_campaign={{campaign.name}}|{{campaign.id}}&utm_medium={{adset.name}}|{{adset.id}}&utm_content={{ad.name}}|{{ad.id}}&utm_term={{placement}}";function Ue({className:t}){return e.jsx(T,{className:t,icon:e.jsx(Se,{}),title:"Parâmetros de URL nos anúncios da Meta",description:"Cole em todos os anúncios para cada venda ser marcada com a campanha, o conjunto e o anúncio certos.",children:e.jsxs("div",{className:"grid gap-5 lg:grid-cols-[1.4fr_1fr]",children:[e.jsxs("div",{className:"space-y-3",children:[e.jsx(N,{label:"Parâmetros de URL",code:Ae}),e.jsxs("p",{className:"text-xs text-muted",children:["Nome ",e.jsx("b",{children:"e"})," ID juntos (",e.jsx("code",{className:"font-mono",children:"nome|id"}),"): mesmo que você renomeie uma campanha, a venda continua ligada a ela pelo ID."]})]}),e.jsxs("ol",{className:"space-y-2.5 text-sm",children:[["No Gerenciador de Anúncios, abra o anúncio (ou selecione vários e clique em Editar).","Desça até “Rastreamento” → “Parâmetros de URL”.","Cole o texto ao lado, exatamente como está, e publique.","Repita em todos os anúncios ativos (e nos novos) — anúncios sem parâmetros aparecem sem campanha."].map((n,o)=>e.jsxs("li",{className:"flex gap-3",children:[e.jsx("span",{className:"flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary",children:o+1}),e.jsx("span",{className:"pt-0.5",children:n})]},n)),e.jsxs("li",{className:"pl-9 text-xs text-muted",children:["Resultado em ",e.jsx(V,{to:"/campanhas",className:"font-semibold text-primary hover:underline",children:"Campanhas"})," e ",e.jsx(V,{to:"/atribuicao",className:"font-semibold text-primary hover:underline",children:"Atribuição"}),"."]})]})]})})}function Le(t=typeof location<"u"?location.origin:""){return`<script src="${t}/utms.js" async defer><\/script>`}function Oe({className:t}){return e.jsx(T,{className:t,icon:e.jsx(oe,{}),title:"Script de UTMs na página de vendas",description:"Garante que as UTMs do anúncio cheguem ao checkout (Hotmart, Kiwify, Cakto, Kirvano…) e às próximas páginas.",children:e.jsxs("div",{className:"grid gap-5 lg:grid-cols-[1.4fr_1fr]",children:[e.jsxs("div",{className:"space-y-3",children:[e.jsx(N,{label:"Cole antes de </head> da página de vendas",code:Le()}),e.jsxs("p",{className:"text-xs text-muted",children:["Leve (≈3 KB), sem cookies de terceiros. Funciona junto com o pixel do PayTracking: o pixel cuida do ",e.jsx("code",{className:"font-mono",children:"xcod"}),"/",e.jsx("code",{className:"font-mono",children:"sck"})," com o id do visitante (melhor para a Hotmart), e este script nunca troca o que o link já tem."]})]}),e.jsxs("ol",{className:"space-y-2.5 text-sm",children:[["Cole o script em todas as páginas de vendas (e na página de obrigado/upsell, se houver).","Ele guarda as UTMs da primeira página e as repassa para todos os links e botões — inclusive os que aparecem depois.","Pronto: o checkout recebe utm_source, utm_campaign, utm_medium, utm_content, utm_term e fbclid."].map((n,o)=>e.jsxs("li",{className:"flex gap-3",children:[e.jsx("span",{className:"flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary",children:o+1}),e.jsx("span",{className:"pt-0.5",children:n})]},n)),e.jsxs("li",{className:"pl-9 text-xs text-muted",children:["Opcional: ",e.jsx("code",{className:"font-mono",children:'data-only="hotmart.com,kiwify.com.br"'})," para decorar só os links do checkout."]})]})]})})}const S={kiwify:{where:"Kiwify → Apps → Webhooks → Adicionar",steps:["Na Kiwify, abra Apps → Webhooks → Adicionar.","Cole a URL acima e salve o webhook."],secret:"Copie o “Token” que a Kiwify mostra no webhook e cole aqui."},hotmart:{where:"Hotmart → Ferramentas → Webhook",steps:["Na Hotmart, abra Ferramentas → Webhook (versão 2.0).","Cole a URL acima e marque: compra aprovada, completa, reembolso, chargeback e cancelamento."],secret:"Copie o Hottok da Hotmart e cole aqui."},cakto:{where:"Cakto → Integrações → Webhooks",steps:["Na Cakto, abra Integrações → Webhooks.","Cole a URL acima e salve."],secret:"Use aqui o mesmo “secret” do webhook na Cakto."},kirvano:{where:"Kirvano → Integrações → Webhooks",steps:["Na Kirvano, abra Integrações → Webhooks.","Cole a URL acima e salve."],secret:"Use aqui o mesmo token do webhook na Kirvano."},lowify:{where:"Lowify → Integrações → Webhooks",steps:["Na Lowify, abra Integrações → Webhooks.","Cole a URL acima e salve. Ela já autentica, não precisa de segredo.","Confira o valor (reais ou centavos) com um pagamento de teste."]},wiapay:{where:"Wiapay → Configurações → Webhooks",steps:["Na Wiapay, abra Configurações → Webhooks.","Cole a URL acima e salve. Ela já autentica, não precisa de segredo.","Confira o valor (reais ou centavos) com um pagamento de teste."]},ggcheckout:{where:"GG Checkout → Configurações → Webhook",steps:["Na GG Checkout, abra Configurações → Webhook → Criar Webhook → Adicionar integração.","Origem: Checkout · Produtos: Todos os produtos · Eventos: marque todos de Pix, Cartão e Assinatura renovada.","Cole a URL e o Secret acima e salve."]},checkout:{where:"No servidor do seu checkout",steps:["Baixe o paytracking.php, suba na pasta dos webhooks e chame quando o PIX for gerado e quando for pago."]}},me="Para a Meta não contar a compra duas vezes, não cadastre este mesmo pixel no campo de Pixel do Facebook da plataforma: o PayTracking já envia o Purchase pela API, com os dados do clique no anúncio.",Q=()=>`whsec_${Array.from(crypto.getRandomValues(new Uint8Array(24)),t=>t.toString(16).padStart(2,"0")).join("")}`,Me=["kiwify","hotmart","cakto","kirvano","ggcheckout","lowify","wiapay","checkout"],ue=()=>{var o;const t=U({queryKey:["providers"],queryFn:()=>M("/v1/integrations/providers"),staleTime:36e5}),n=s=>Me.indexOf(s)+1||99;return[...((o=t.data)==null?void 0:o.providers)??[]].sort((s,r)=>n(s.provider)-n(r.provider))},qe={checkout:{letter:"",cls:"bg-gradient-to-br from-[#3b82f6] to-[#1d4ed8]"},kiwify:{letter:"K",cls:"bg-gradient-to-br from-emerald-600 to-emerald-800"},hotmart:{letter:"H",cls:"bg-gradient-to-br from-orange-600 to-red-700"},cakto:{letter:"C",cls:"bg-gradient-to-br from-sky-600 to-blue-800"},kirvano:{letter:"Kv",cls:"bg-gradient-to-br from-violet-600 to-purple-800"},lowify:{letter:"L",cls:"bg-gradient-to-br from-teal-600 to-cyan-800"},wiapay:{letter:"W",cls:"bg-gradient-to-br from-pink-600 to-rose-800"},ggcheckout:{letter:"GG",cls:"bg-gradient-to-br from-blue-600 to-blue-800"}},Ke={kiwify:{src:"/brands/kiwify.svg"},hotmart:{src:"/brands/hotmart.svg"},cakto:{src:"/brands/cakto.svg"},kirvano:{src:"/brands/kirvano.png"},lowify:{src:"/brands/lowify.png",fill:!0},ggcheckout:{src:"/brands/ggcheckout.png",fill:!0}};function H({provider:t,className:n}){var r;const o=Ke[t];if(o)return e.jsx("span",{"aria-hidden":!0,className:C("flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-inset ring-black/10",n??"h-11 w-11"),children:e.jsx("img",{src:o.src,alt:"",draggable:!1,className:o.fill?"h-full w-full object-cover":"h-[68%] w-[68%] object-contain"})});const s=qe[t]??{letter:((r=t[0])==null?void 0:r.toUpperCase())??"?",cls:"bg-surface-3"};return e.jsx("span",{"aria-hidden":!0,className:C("flex shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white shadow-sm ring-1 ring-inset ring-white/10",s.cls,n??"h-11 w-11"),children:t==="checkout"?e.jsx(oe,{className:"h-5 w-5"}):s.letter})}function aa(){var c,y,F;he();const t=$e(),n=fe(),o=q(),[s,r]=pe(),[l,m]=p.useState(null),d=U({queryKey:["integrations"],queryFn:()=>M("/v1/integrations"),refetchInterval:l?4e3:!1}),u=U({queryKey:["pixels"],queryFn:()=>M("/v1/pixels")}),[h,$]=p.useState(null),[g,w]=p.useState(null),b=()=>n.invalidateQueries({queryKey:["integrations"]}),x=ge({mutationFn:({id:a,body:k})=>te(`/v1/integrations/${a}`,k),onSuccess:()=>{o.ok("Integração atualizada"),b()},onError:a=>o.err(a)}),i=t.can("admin"),v=a=>{var k,j;return(j=(((k=u.data)==null?void 0:k.pixels)??[]).find(P=>P.id===a))==null?void 0:j.name};return p.useEffect(()=>{var k;const a=s.get("nova");if(a&&i){a==="1"?(k=document.getElementById("plataformas"))==null||k.scrollIntoView({behavior:"smooth"}):$(a);const j=new URLSearchParams(s);j.delete("nova"),r(j,{replace:!0})}},[s,i,r]),e.jsxs(e.Fragment,{children:[e.jsx(xe,{title:"Integrações",eyebrow:"Configuração",description:"Conecte onde você vende. Só entra como venda o pagamento aprovado."}),l&&e.jsx(Ge,{r:l,integ:(((c=d.data)==null?void 0:c.integrations)??[]).find(a=>a.id===l.id),onSaved:b,onDone:()=>m(null)},l.token),d.isError?e.jsx(T,{children:e.jsx(ve,{error:d.error,onRetry:()=>d.refetch()})}):d.data?d.data.integrations.length===0?!i&&e.jsx(T,{children:e.jsx(be,{icon:e.jsx(ke,{}),title:"Nenhuma integração",description:"Peça ao administrador da conta para conectar a plataforma de pagamento."})}):e.jsx("div",{className:"grid gap-5 xl:grid-cols-2",children:d.data.integrations.map(a=>{var P,G,D,B,W;const k=a.requiresSecret&&!a.secretConfigured,j=((P=a.stats)==null?void 0:P.rejected)??0;return e.jsxs("article",{className:"card card-interactive p-5",children:[e.jsxs("div",{className:"flex flex-wrap items-start justify-between gap-3",children:[e.jsxs("div",{className:"flex min-w-0 flex-1 items-center gap-3",children:[e.jsx(H,{provider:a.provider}),e.jsxs("div",{className:"min-w-0",children:[e.jsx("h2",{className:"truncate font-semibold",children:a.name}),e.jsx("p",{className:"truncate text-xs text-muted",children:a.name===a.providerLabel?"Avisos de venda por webhook":a.providerLabel})]})]}),e.jsxs("div",{className:"flex items-center gap-2",children:[a.active&&!a.sendToMeta&&e.jsxs(z,{tone:"info",children:[e.jsx(Y,{className:"h-3 w-3","aria-hidden":!0}),"Modo sombra"]}),e.jsx(z,{tone:a.active?k?"warn":a.lastReceivedAt?"ok":"info":"neutral",dot:!0,children:a.active?k?"Falta o segredo":a.lastReceivedAt?"Ativa":"Aguardando 1ª venda":"Pausada"}),i&&e.jsx(O,{checked:a.active,label:`Ativar ${a.name}`,onChange:f=>x.mutate({id:a.id,body:{active:f}})})]})]}),e.jsxs("div",{className:"mt-5 grid grid-cols-3 items-stretch gap-2",children:[e.jsx(A,{label:"Processados (7 dias)",value:X(((G=a.stats)==null?void 0:G.processed)??0)}),e.jsx(A,{label:"Rejeitados",value:X(j),tone:j>0?"err":void 0}),e.jsx(A,{label:"Último webhook",value:_e(a.lastReceivedAt),small:!0})]}),e.jsxs("dl",{className:"mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]",children:[e.jsx("dt",{className:"text-muted",children:"Token"}),e.jsx("dd",{className:"font-mono",children:a.tokenHint}),e.jsx("dt",{className:"text-muted",children:"Segredo"}),e.jsx("dd",{children:a.secretConfigured?e.jsxs("span",{className:"inline-flex items-center gap-1 text-ok",children:[e.jsx(we,{className:"h-3.5 w-3.5","aria-hidden":!0}),"configurado"]}):a.requiresSecret?e.jsx("span",{className:"text-err",children:"obrigatório"}):"opcional"}),e.jsx("dt",{className:"text-muted",children:"Pixel padrão"}),e.jsx("dd",{className:"truncate",children:e.jsx(ye,{kind:"pixel",value:v(a.defaultPixelId),fallback:"por produto"})}),a.configurableAmountUnit&&e.jsxs(e.Fragment,{children:[e.jsx("dt",{className:"text-muted",children:"Unidade do valor"}),e.jsx("dd",{children:a.amountUnit==="minor"?"centavos":"reais"})]})]}),e.jsxs("div",{className:C("mt-4 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3",a.sendToMeta?"border-border bg-surface-2/40":"border-info/30 bg-info/[0.06]"),children:[e.jsxs("div",{className:"min-w-0",children:[e.jsxs("p",{className:"flex items-center gap-1.5 text-[13px] font-semibold",children:[a.sendToMeta?e.jsx(Pe,{className:"h-3.5 w-3.5 text-primary","aria-hidden":!0}):e.jsx(Y,{className:"h-3.5 w-3.5 text-info","aria-hidden":!0}),a.sendToMeta?"Enviando à Meta":"Modo sombra: registra sem enviar à Meta"]}),e.jsx("p",{className:"mt-0.5 text-xs text-muted",children:a.sendToMeta?"Vendas aprovadas viram Purchase na Conversions API.":"Use enquanto o sistema antigo ainda envia as conversões. Ao ligar, só as vendas novas são enviadas."})]}),i&&e.jsx(O,{checked:a.sendToMeta,label:`Enviar vendas de ${a.name} à Meta`,onChange:f=>x.mutate({id:a.id,body:{sendToMeta:f}})})]}),e.jsxs("details",{className:"group mt-3 text-xs text-muted",children:[e.jsxs("summary",{className:"inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-primary [&::-webkit-details-marker]:hidden",children:["Como configurar",e.jsx(Re,{className:"h-3.5 w-3.5 transition group-open:rotate-180","aria-hidden":!0})]}),e.jsxs("p",{className:"mt-2 leading-relaxed",children:[(D=S[a.provider])==null?void 0:D.where,". ",(B=S[a.provider])==null?void 0:B.secret," ",a.provider!=="checkout"&&me," A URL completa só aparece na criação: se perdeu, use “Novo token”."]})]}),i&&e.jsxs("div",{className:"mt-4 flex flex-wrap gap-2 border-t border-border pt-4",children:[a.provider==="checkout"&&e.jsxs(_,{size:"sm",icon:e.jsx(ie,{className:"h-4 w-4"}),title:"O token só aparece na criação: o arquivo vem sem ele (defina PAYTRACKING_TOKEN). Para um arquivo completo, use “Novo token”.",onClick:()=>le("paytracking.php",ce({webhookUrl:de(location.origin),token:null})),children:[e.jsx("span",{className:"sm:hidden",children:"Baixar PHP"}),e.jsx("span",{className:"hidden sm:inline",children:"Baixar paytracking.php (sem token)"})]}),e.jsx(_,{size:"sm",icon:e.jsx(Te,{className:"h-4 w-4"}),onClick:()=>w(a),children:a.secretConfigured?"Trocar segredo":"Definir segredo"}),e.jsxs(E,{"aria-label":"Pixel padrão",className:"h-8 w-[180px] rounded-lg text-base sm:text-[13px]",value:a.defaultPixelId??"",onChange:f=>x.mutate({id:a.id,body:{defaultPixelId:f.target.value||null}}),children:[e.jsx("option",{value:"",children:"Pixel: por produto"}),(((W=u.data)==null?void 0:W.pixels)??[]).map(f=>e.jsx("option",{value:f.id,children:ee("pixel",f.name)},f.id))]}),a.configurableAmountUnit&&e.jsxs(E,{"aria-label":"Unidade do valor",className:"h-8 w-[150px] rounded-lg text-base sm:text-[13px]",value:a.amountUnit,onChange:f=>x.mutate({id:a.id,body:{amountUnit:f.target.value}}),children:[e.jsx("option",{value:"major",children:"Valor em reais"}),e.jsx("option",{value:"minor",children:"Valor em centavos"})]}),e.jsx(J,{size:"sm",title:"Gerar nova URL e token?",description:"A URL e o token atuais deixam de funcionar imediatamente. Atualize no gateway (ou baixe o PHP de novo).",confirmLabel:"Gerar",onConfirm:async()=>{const f=await ae(`/v1/integrations/${a.id}/rotate-token`);m({id:a.id,rotated:!0,url:f.webhookUrl,token:f.token,provider:a.provider})},children:"Novo token"}),e.jsx(J,{size:"sm",variant:"ghost",danger:!0,title:`Excluir ${a.name}?`,description:"Webhooks enviados para esta URL passam a ser recusados.",confirmLabel:"Excluir",onConfirm:async()=>{await je(`/v1/integrations/${a.id}`),await b()},children:"Excluir"})]})]},a.id)})}):e.jsxs("div",{className:"grid gap-4 xl:grid-cols-2",children:[e.jsx(L,{className:"h-64"}),e.jsx(L,{className:"h-64"})]}),i&&e.jsx(He,{connected:(((y=d.data)==null?void 0:y.integrations)??[]).map(a=>a.provider),onPick:$}),e.jsx("h2",{className:"mb-4 mt-10 text-lg font-semibold",children:"Para cada venda aparecer com o anúncio certo"}),e.jsx(Ue,{className:"mb-6"}),e.jsx(Oe,{}),h&&e.jsx(De,{provider:h,pixels:((F=u.data)==null?void 0:F.pixels)??[],onClose:()=>$(null),onCreated:a=>{$(null),m(a),b()}}),g&&e.jsx(Be,{integ:g,onClose:()=>w(null),onSave:async a=>{await x.mutateAsync({id:g.id,body:{secret:a}}),w(null)}})]})}function A({label:t,value:n,tone:o,small:s}){return e.jsxs("div",{className:"rounded-xl border border-border bg-surface-2/50 px-3 py-2.5",children:[e.jsx("p",{className:"text-[11px] leading-tight text-muted sm:truncate",children:t}),e.jsx("p",{className:C("num mt-1 font-semibold leading-tight sm:truncate",s?"text-[13px]":"text-lg",o==="err"&&"text-err"),children:n})]})}function He({connected:t,onPick:n}){const o=ue();return e.jsxs("section",{id:"plataformas",className:"scroll-mt-20 pt-2","aria-labelledby":"plataformas-t",children:[e.jsx("h2",{id:"plataformas-t",className:C("text-lg font-semibold",t.length>0&&"mt-8"),children:t.length?"Conectar outra plataforma":"Onde você vende?"}),e.jsx("p",{className:"mt-0.5 text-sm text-muted",children:"Clique na plataforma, copie a URL e cole lá. Leva cerca de 2 minutos."}),e.jsxs("div",{className:"mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4",children:[o.length===0&&Array.from({length:8},(s,r)=>e.jsx(L,{className:"h-[76px]"},r)),o.map(s=>{const r=t.filter(l=>l===s.provider).length;return e.jsxs("button",{type:"button",onClick:()=>n(s.provider),"aria-label":`Conectar ${s.label}`,className:"card card-interactive group flex items-center gap-3 p-3.5 text-left sm:p-4",children:[e.jsx(H,{provider:s.provider}),e.jsxs("span",{className:"min-w-0 flex-1",children:[e.jsx("span",{className:"block text-sm font-semibold leading-tight",children:s.label}),e.jsx("span",{className:C("mt-1 block text-xs",r?"text-ok":"text-muted"),children:r?r>1?`${r} conectadas`:"Conectada":"Conectar"})]}),e.jsx(Ne,{className:"hidden h-4 w-4 shrink-0 text-subtle transition group-hover:text-primary sm:block","aria-hidden":!0})]},s.provider)})]})]})}function Fe({r:t,integ:n,onSaved:o}){var x;const s=q(),[r,l]=p.useState(""),[m,d]=p.useState(!1),u=S[t.provider],h=!!(u!=null&&u.secret),$=!!(n!=null&&n.secretConfigured),g=!!(n!=null&&n.lastReceivedAt),w=((x=n==null?void 0:n.stats)==null?void 0:x.rejected)??0,b=({n:i,done:v,title:c,children:y})=>e.jsxs("li",{className:"flex gap-3 sm:gap-4",children:[e.jsx("span",{className:C("flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold",v?"bg-ok/15 text-ok":"bg-primary/15 text-primary"),children:v?e.jsx(ne,{className:"h-4 w-4","aria-label":"Feito"}):i}),e.jsxs("div",{className:"min-w-0 flex-1 pt-1",children:[e.jsx("h3",{className:"font-semibold",children:c}),e.jsx("div",{className:"mt-2 space-y-3 text-sm text-muted",children:y})]})]});return e.jsxs("ol",{className:"relative mt-6 space-y-7",children:[b({n:1,title:"Cole esta URL na plataforma",children:e.jsxs(e.Fragment,{children:[e.jsx(N,{label:"URL do webhook",code:t.url}),t.provider==="ggcheckout"&&t.secret&&e.jsx(N,{label:"Secret",code:t.secret}),e.jsx("ul",{className:"space-y-1.5",children:u==null?void 0:u.steps.map(i=>e.jsxs("li",{className:"flex gap-2",children:[e.jsx("span",{"aria-hidden":!0,children:"•"}),e.jsx("span",{children:i})]},i))}),e.jsx("p",{className:"text-xs",children:me})]})}),h&&b({n:2,done:$,title:$?"Segredo salvo":"Cole o segredo aqui",children:$?e.jsx("p",{children:"Só avisos verdadeiros da plataforma são aceitos."}):e.jsxs(e.Fragment,{children:[e.jsx("p",{children:u.secret}),e.jsxs("form",{className:"flex max-w-xl gap-2",onSubmit:async i=>{i.preventDefault(),d(!0);try{await te(`/v1/integrations/${t.id}`,{secret:r}),l(""),s.ok("Segredo salvo"),o()}catch(v){s.err(v)}finally{d(!1)}},children:[e.jsx(K,{"aria-label":"Segredo do webhook",type:"password",autoComplete:"off",value:r,onChange:i=>l(i.target.value)}),e.jsx(_,{type:"submit",variant:"primary",loading:m,disabled:r.trim().length<4,children:"Salvar"})]}),e.jsx("p",{className:"text-xs",children:"Sem ele, os avisos são recusados por segurança e nenhuma venda entra."})]})}),!t.rotated&&b({n:h?3:2,done:g,title:g?"Primeiro aviso recebido. Tudo pronto!":"Aguardando o primeiro aviso…",children:g?e.jsx("p",{children:"As próximas vendas aparecem sozinhas em Vendas."}):e.jsxs(e.Fragment,{children:[e.jsxs("p",{className:"flex items-center gap-2",children:[e.jsx(Ce,{className:"h-4 w-4 shrink-0"}),"Faça uma venda de teste. Esta tela avisa sozinha quando chegar."]}),w>0&&e.jsxs("p",{className:"text-warn",children:["Chegou um aviso, mas ele foi recusado: ",$?"o segredo não confere com o da plataforma.":"falta salvar o segredo no passo 2."]})]})})]})}function Ge({r:t,integ:n,onSaved:o,onDone:s}){const r=t.provider==="checkout",l=de(t.url),[m,d]=p.useState(!1),u=p.useRef(null);return p.useEffect(()=>{var h;(h=u.current)==null||h.scrollIntoView({block:"start"})},[]),e.jsxs("section",{ref:u,className:"card relative mb-6 scroll-mt-20 overflow-hidden border-ok/30 p-5 animate-slide-up sm:p-6",children:[e.jsx("div",{className:"pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-ok/10 blur-3xl","aria-hidden":!0}),e.jsxs("div",{className:"relative flex flex-wrap items-start justify-between gap-3",children:[e.jsxs("div",{className:"flex items-start gap-3",children:[e.jsx(H,{provider:t.provider,className:"h-10 w-10"}),e.jsxs("div",{children:[e.jsx("h2",{className:"text-lg font-semibold",children:r?"Checkout próprio criado":t.rotated?"Nova URL gerada":`Conectar ${(n==null?void 0:n.providerLabel)??"plataforma"}`}),e.jsx("p",{className:"text-sm text-muted",children:r?"Copie agora: o token não será exibido novamente.":"Copie a URL agora: ela não será exibida de novo."})]})]}),e.jsx(_,{size:"sm",onClick:s,children:"Concluído"})]}),r?e.jsxs("div",{className:"relative mt-6 grid gap-6 lg:grid-cols-2",children:[e.jsxs("div",{className:"space-y-4",children:[e.jsxs("div",{className:"rounded-2xl border border-primary/25 bg-primary/[0.06] p-5",children:[e.jsxs("p",{className:"flex items-center gap-2 text-sm font-semibold",children:[e.jsx(Ee,{className:"h-4 w-4 text-primary","aria-hidden":!0}),"1. Baixe o paytracking.php já configurado"]}),e.jsxs("p",{className:"mt-1 text-xs text-muted",children:["Gerado no seu navegador com a URL, o token",t.secret?" e o segredo":""," desta integração. É um arquivo novo e independente: pode ficar ao lado do paytrack_dispatch.php antigo sem misturar nada. Guarde como um segredo."]}),e.jsx(_,{variant:"primary",className:"mt-4 w-full",icon:m?e.jsx(ne,{className:"h-4 w-4"}):e.jsx(ie,{className:"h-4 w-4"}),onClick:()=>{le("paytracking.php",ce({webhookUrl:l,token:t.token,secret:t.secret})),d(!0)},children:m?"Baixado — baixar de novo":"Baixar paytracking.php"}),!t.secret&&e.jsx("p",{className:"mt-3 text-xs text-warn",children:"Sem segredo: qualquer pessoa com o token consegue enviar vendas. Defina um segredo no cartão da integração e baixe o arquivo de novo."})]}),t.sendToMeta===!1&&e.jsx(se,{tone:"info",title:"Modo sombra ligado",children:"As vendas serão registradas aqui, mas nada vai para a Meta enquanto o sistema antigo estiver ativo. Quando trocar, ligue “Enviar à Meta” no cartão da integração."}),e.jsx(N,{label:"URL (Authorization: Bearer)",code:l}),e.jsx(N,{label:"Token",code:t.token})]}),e.jsxs("div",{className:"space-y-4",children:[e.jsx("p",{className:"text-sm font-semibold",children:"2. Suba na pasta dos webhooks e inclua no topo"}),e.jsx(N,{label:"webhook do gateway (EFI, Woovi…)",code:"require_once __DIR__ . '/paytracking.php';"}),e.jsx("p",{className:"text-sm font-semibold",children:"3. Chame nos momentos certos"}),e.jsx(N,{label:"PIX gerado · pago · estorno · expirado",code:["// PIX/boleto gerado → venda pendente (não vira Purchase)","\\PayTracking\\Checkout::pixGerado($transacao, 'efi');","","// PIX pago → venda aprovada → Purchase na Meta (com order bumps via $pdo)","\\PayTracking\\Checkout::pagamentoAprovado($transacao, $pdo, 'efi');","","// estorno do pagamento","\\PayTracking\\Checkout::reembolso($transacao, 'efi');","","// PIX expirado / pedido cancelado antes de pagar","\\PayTracking\\Checkout::cancelado($transacao, 'efi');"].join(`
`)}),e.jsxs("p",{className:"text-xs text-muted",children:["Nunca interrompe o seu checkout: retorna ",e.jsx("code",{className:"font-mono",children:"true"}),"/",e.jsx("code",{className:"font-mono",children:"false"})," e registra o motivo em ",e.jsx("code",{className:"font-mono",children:"logs/paytracking.log"}),". Pode manter as chamadas do arquivo antigo enquanto migra — o Purchase usa o mesmo event_id, então a Meta conta uma venda só."]})]})]}):e.jsx(Fe,{r:t,integ:n,onSaved:o})]})}function De({provider:t,pixels:n,onClose:o,onCreated:s}){const r=q(),[l,m]=p.useState(""),[d,u]=p.useState(""),[h,$]=p.useState("major"),[g,w]=p.useState(!0),[b,x]=p.useState(!1),i=ue().find(c=>c.provider===t),v=t==="checkout";return e.jsx(re,{open:!0,size:"lg",onClose:o,title:`Conectar ${(i==null?void 0:i.label)??"plataforma"}`,description:v?S.checkout.steps[0]:"Confira as opções e gere a sua URL. O próximo passo mostra onde colar.",footer:e.jsxs(e.Fragment,{children:[e.jsx(_,{variant:"ghost",onClick:o,children:"Cancelar"}),e.jsx(_,{variant:"primary",loading:b,disabled:l.length>0&&l.length<4,onClick:async()=>{x(!0);try{const c=t==="ggcheckout"?Q():l||void 0,y=await ae("/v1/integrations",{provider:t,secret:c,defaultPixelId:d||void 0,amountUnit:h,sendToMeta:g});s({id:y.integration.id,url:y.webhookUrl,token:y.token,provider:t,secret:c,sendToMeta:g})}catch(c){r.err(c)}finally{x(!1)}},children:v?"Criar integração":"Gerar minha URL"})]}),children:e.jsxs("div",{className:"space-y-5",children:[v&&e.jsx(R,{label:"Segredo de assinatura (recomendado)",htmlFor:"sec",hint:"Vai junto no paytracking.php. Com ele, o PayTracking só aceita envios assinados com HMAC-SHA256.",children:e.jsxs("div",{className:"flex gap-2",children:[e.jsx(K,{id:"sec",type:"password",autoComplete:"off",value:l,onChange:c=>m(c.target.value)}),e.jsx(_,{onClick:()=>m(Q()),children:"Gerar"})]})}),e.jsxs("div",{className:"grid gap-4 sm:grid-cols-2",children:[e.jsx(R,{label:"Pixel padrão",htmlFor:"px",hint:"Usado quando o produto da venda não estiver em nenhum pixel.",children:e.jsxs(E,{id:"px",value:d,onChange:c=>u(c.target.value),children:[e.jsx("option",{value:"",children:"Somente por produto"}),n.map(c=>e.jsx("option",{value:c.id,children:ee("pixel",c.name)},c.id))]})}),(i==null?void 0:i.configurableAmountUnit)&&e.jsx(R,{label:"Unidade do valor enviado",htmlFor:"unit",hint:"O sistema não adivinha: confirme com um pagamento de teste.",children:e.jsxs(E,{id:"unit",value:h,onChange:c=>$(c.target.value),children:[e.jsx("option",{value:"major",children:"Reais (197.00)"}),e.jsx("option",{value:"minor",children:"Centavos (19700)"})]})})]}),e.jsxs("div",{className:C("flex items-start justify-between gap-4 rounded-2xl border p-4",g?"border-border":"border-info/30 bg-info/[0.06]"),children:[e.jsxs("div",{children:[e.jsx("p",{className:"text-sm font-semibold",children:"Enviar vendas à Meta (Conversions API)"}),e.jsx("p",{className:"mt-1 text-xs text-muted",children:g?"Desligue se outro sistema (ex.: o PayTracking antigo) ainda envia estas conversões: as vendas ficam registradas aqui em modo sombra, sem duplicar nada na Meta.":"Modo sombra: tudo é registrado e aparece no painel, mas nada vai para a Meta. Ligue quando o sistema antigo for desativado."})]}),e.jsx(O,{checked:g,label:"Enviar vendas à Meta",onChange:w})]}),v&&e.jsx(se,{tone:"info",title:"Order bumps, UTMs e event_id já incluídos",children:"O paytracking.php lê os bumps da tabela transacoes_adicionais e reaproveita o purchase_event_id salvo pelo seu checkout, para a Meta deduplicar com o Pixel."})]})})}function Be({integ:t,onClose:n,onSave:o}){const[s,r]=p.useState(""),[l,m]=p.useState(!1);return e.jsx(re,{open:!0,onClose:n,title:`Segredo — ${t.name}`,description:t.authMethod,footer:e.jsxs(e.Fragment,{children:[!t.requiresSecret&&t.secretConfigured&&e.jsx(_,{variant:"ghost",onClick:async()=>{m(!0),await o(null).finally(()=>m(!1))},children:"Remover segredo"}),e.jsx(_,{variant:"primary",loading:l,disabled:s.length<4,onClick:async()=>{m(!0),await o(s).finally(()=>m(!1))},children:"Salvar"})]}),children:e.jsx(R,{label:"Novo segredo",htmlFor:"ns",hint:t.provider==="checkout"?"Depois de salvar, baixe o paytracking.php de novo (ou defina PAYTRACKING_SECRET com o mesmo valor). Armazenado criptografado.":"Armazenado criptografado. Nunca é exibido novamente.",children:e.jsx(K,{id:"ns",type:"password",autoComplete:"off",value:s,onChange:d=>r(d.target.value)})})})}export{aa as default};
