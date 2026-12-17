<?php
/**
 * Integração UniCesumar — BFF (PHP / HostGator)
 * ------------------------------------------------------------------
 * Espelho de server/ucService.ts. Fontes de dados (em ordem):
 *  1. API nova do site  https://www.unicesumar.edu.br/api/v1/   (catálogo, estados, polos, ofertas, matriz)
 *  2. Página do curso no site novo (conteúdo CMS embutido no payload do Next.js)
 *  3. Gateway antigo (reserva + envio de leads)
 *
 * O front recebe os dados no MESMO FORMATO de antes (idCurso, nmCurso, idEstado,
 * nmEstado, idPolo, nmPolo, vlPrimeira, vlDemais...). `_fonte` = 'novo' | 'legado'.
 *
 * Ações: cursos | estados | polos | preco | cursoConteudo | interessado (POST) | diagnostico | limparCache
 */

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if (isset($_SERVER['REQUEST_METHOD']) && $_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// ============================== CONFIG ==============================
define('UC_SITE', 'https://www.unicesumar.edu.br');
define('UC_NEW_API', UC_SITE . '/api/v1/');
define('UC_BRAND', 'unicesumar');
define('UC_LEGACY_BASE', 'https://gateway.unicesumar.edu.br/');
define('UC_LEGACY_CAP', UC_LEGACY_BASE . 'central-captacao-standalone-api/');
define('UC_UA', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36');

/** Envia o lead também para a base da UniCesumar (gateway antigo). */
define('UC_ENVIAR_LEAD', true);

define('TTL_CATALOGO', 3600);
define('TTL_LOCALIDADES', 3600);
define('TTL_OFERTA', 900);
define('TTL_CONTEUDO', 21600);

$codes = [66, 97, 115, 105, 99, 32, 81, 86, 86, 85, 83, 70, 57, 84, 82, 86, 74, 87, 82, 86, 73, 54, 99, 50, 86, 106, 99, 109, 86, 48];
$UC_LEGACY_BASIC = '';
foreach ($codes as $c) $UC_LEGACY_BASIC .= chr($c);

// ============================== CACHE (arquivo) ==============================
function uc_cache_dir()
{
    $dir = rtrim(sys_get_temp_dir(), '/') . '/uc_cache_' . substr(md5(__DIR__), 0, 8);
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    return $dir;
}

function uc_cache_get($key)
{
    $f = uc_cache_dir() . '/' . md5($key) . '.json';
    if (!is_file($f)) return null;
    $raw = @file_get_contents($f);
    if ($raw === false) return null;
    $d = json_decode($raw, true);
    if (!is_array($d) || !isset($d['exp']) || $d['exp'] < time()) return null;
    return array_key_exists('val', $d) ? $d['val'] : null;
}

function uc_cache_set($key, $val, $ttl)
{
    $f = uc_cache_dir() . '/' . md5($key) . '.json';
    @file_put_contents($f, json_encode(['exp' => time() + $ttl, 'val' => $val]), LOCK_EX);
}

/** Executa $fn e guarda o resultado. Exceções não são guardadas. */
function uc_cached($key, $ttl, $fn)
{
    $hit = uc_cache_get($key);
    if ($hit !== null) return $hit;
    $val = $fn();
    if ($val !== null) uc_cache_set($key, $val, $ttl);
    return $val;
}

function uc_cache_clear()
{
    foreach (glob(uc_cache_dir() . '/*.json') ?: [] as $f) @unlink($f);
}

// ============================== HTTP ==============================
function uc_http($url, $opts = [])
{
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    curl_setopt($ch, CURLOPT_MAXREDIRS, 5);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 6);
    curl_setopt($ch, CURLOPT_TIMEOUT, isset($opts['timeout']) ? $opts['timeout'] : 15);
    curl_setopt($ch, CURLOPT_ENCODING, '');
    if (!empty($opts['method']) && $opts['method'] !== 'GET') {
        curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $opts['method']);
    }
    if (isset($opts['body'])) curl_setopt($ch, CURLOPT_POSTFIELDS, $opts['body']);
    if (!empty($opts['headers'])) curl_setopt($ch, CURLOPT_HTTPHEADER, $opts['headers']);
    $body = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $finalUrl = curl_getinfo($ch, CURLINFO_EFFECTIVE_URL);
    $err = curl_error($ch);
    curl_close($ch);
    return ['status' => $status, 'body' => $body === false ? '' : $body, 'url' => $finalUrl, 'error' => $err];
}

function uc_new_api($path, $params = null)
{
    $qs = '';
    if ($params) {
        $clean = [];
        foreach ($params as $k => $v) if ($v !== null && $v !== '') $clean[$k] = $v;
        $qs = '?' . http_build_query($clean);
    }
    $r = uc_http(UC_NEW_API . $path . $qs, ['headers' => [
        'Accept: application/json',
        'User-Agent: ' . UC_UA,
        'Origin: ' . UC_SITE,
        'Referer: ' . UC_SITE . '/cursos/',
        'Accept-Language: pt-BR,pt;q=0.9',
    ]]);
    if ($r['status'] < 200 || $r['status'] >= 300) {
        throw new Exception("API nova $path -> HTTP {$r['status']} {$r['error']}");
    }
    $j = json_decode($r['body'], true);
    if ($j === null) throw new Exception("API nova $path -> resposta não é JSON");
    if (isset($j['success']) && $j['success'] === false) throw new Exception("API nova $path -> erro");
    return $j;
}

function uc_items($j)
{
    if (!is_array($j)) return [];
    if (isset($j['items']) && is_array($j['items'])) return $j['items'];
    if (isset($j['data']['items']) && is_array($j['data']['items'])) return $j['data']['items'];
    if (isset($j['data']) && is_array($j['data']) && array_keys($j['data']) === range(0, count($j['data']) - 1)) return $j['data'];
    if (array_keys($j) === range(0, count($j) - 1)) return $j;
    return [];
}

// --------------------------- gateway antigo ---------------------------
function uc_legacy_token()
{
    global $UC_LEGACY_BASIC;
    static $tok = null;
    if ($tok) return $tok;
    $cached = uc_cache_get('legado:token');
    if ($cached) return $tok = $cached;
    $r = uc_http(UC_LEGACY_BASE . 'auth-server/oauth/token', [
        'method' => 'POST',
        'body' => 'grant_type=client_credentials',
        'headers' => ['Authorization: ' . $UC_LEGACY_BASIC, 'Content-Type: application/x-www-form-urlencoded'],
    ]);
    if ($r['status'] !== 200) throw new Exception('OAuth legado ' . $r['status']);
    $d = json_decode($r['body'], true);
    if (empty($d['access_token'])) throw new Exception('OAuth legado sem access_token');
    uc_cache_set('legado:token', $d['access_token'], 55 * 60);
    return $tok = $d['access_token'];
}

function uc_legacy_get($path)
{
    $tok = uc_legacy_token();
    $r = uc_http(UC_LEGACY_CAP . $path, ['headers' => ['Authorization: bearer ' . $tok]]);
    if ($r['status'] < 200 || $r['status'] >= 300) throw new Exception("Gateway legado $path -> HTTP {$r['status']}");
    return $r['body'] === '' ? null : json_decode($r['body'], true);
}

function uc_legacy_try($path)
{
    try { return uc_legacy_get($path); } catch (Exception $e) { return null; }
}

function uc_espre($idCurso)
{
    return ($idCurso && strpos($idCurso, 'EGRAD_') === 0) ? 'ESPRE_' . substr($idCurso, 6) : null;
}

// ============================== HELPERS ==============================
function uc_meses($s)
{
    if (!$s) return null;
    if (preg_match('/(\d+)\s*m[eê]s/iu', $s, $m)) return (int) $m[1];
    if (preg_match('/(\d+)\s*ano/iu', $s, $m)) return (int) $m[1] * 12;
    return is_numeric($s) ? (int) $s : null;
}

function uc_fix_caps($name)
{
    if ($name !== '' && $name === mb_strtoupper($name, 'UTF-8') && preg_match('/[A-Z]/', $name)) {
        $low = mb_strtolower($name, 'UTF-8');
        return mb_strtoupper(mb_substr($low, 0, 1, 'UTF-8'), 'UTF-8') . mb_substr($low, 1, null, 'UTF-8');
    }
    return $name;
}

function uc_is_sigla($v)
{
    return is_string($v) && preg_match('/^[A-Za-z]{2}$/', $v);
}

// ============================== CATÁLOGO ==============================
function uc_normalize_new_course($x)
{
    $cats = ['GRADUACAO' => 'EGRAD', 'POS_GRADUACAO' => 'EPOS', 'TECNICO' => 'ETEC'];
    $sc = isset($x['contentstack']['showcase_course_data']) ? $x['contentstack']['showcase_course_data'] : [];
    $fc = isset($x['contentstack']['featured_card']) ? $x['contentstack']['featured_card'] : [];
    $href = null;
    if (isset($fc['href'])) $href = is_string($fc['href']) ? $fc['href'] : (isset($fc['href']['href']) ? $fc['href']['href'] : null);
    $dur = !empty($sc['duration']) ? $sc['duration'] : (isset($x['duration']) ? $x['duration'] : null);
    $meses = uc_meses($dur);
    $cat = isset($x['courseCategory']) ? $x['courseCategory'] : '';
    return [
        'idCurso' => (string) $x['courseId'],
        'nmCurso' => uc_fix_caps(trim((string) (isset($x['name']) ? $x['name'] : ''))),
        'tipo' => isset($cats[$cat]) ? $cats[$cat] : $cat,
        'cdCategoria' => $cat,
        'modalidade' => isset($x['modality']) ? $x['modality'] : null,
        'nmModalidade' => isset($x['modalityName']) ? $x['modalityName'] : null,
        'dsModalidade' => isset($x['courseType']) ? $x['courseType'] : null,
        'dsDuracao' => $meses ? (string) $meses : '',
        'dsDuracao_real' => $dur,
        'nicho' => ['nmNicho' => isset($x['area']) ? $x['area'] : ''],
        'cdUrlCurso' => $href ?: null,
        'descricaoCurta' => isset($sc['description']) ? $sc['description'] : null,
        'vlAPartirDe' => isset($x['minPrice']) ? $x['minPrice'] : null,
        'vlPrimeiraAPartirDe' => isset($x['firstPaymentAmount']) ? $x['firstPaymentAmount'] : null,
        'vlBrutoAPartirDe' => isset($x['originalPrice']) ? $x['originalPrice'] : null,
        '_isSemipresencial' => (isset($x['modality']) && $x['modality'] === 'SEMIPRESENCIAL'),
        '_fonte' => 'novo',
    ];
}

function uc_normalize_legacy_course($c)
{
    $id = (string) (isset($c['idCurso']) ? $c['idCurso'] : '');
    $prefix = explode('_', $id)[0];
    $tipo = $prefix === 'ESPRE' ? 'EGRAD' : ($prefix === 'HPOS' ? 'EPOS' : $prefix);
    $map = ['EGRAD' => 'GRADUACAO', 'EPOS' => 'POS_GRADUACAO', 'ETEC' => 'TECNICO'];
    $c['tipo'] = $tipo;
    $c['cdCategoria'] = isset($map[$tipo]) ? $map[$tipo] : $tipo;
    $c['modalidade'] = $prefix === 'ESPRE' ? 'SEMIPRESENCIAL' : 'EAD';
    $c['_isSemipresencial'] = $prefix === 'ESPRE';
    $c['_fonte'] = 'legado';
    return $c;
}

function uc_catalogo_novo()
{
    static $mem = null;
    if ($mem !== null) return $mem;
    if (uc_cache_get('catalogo:novo:falha')) throw new Exception('API nova indisponível (falha recente, aguardando 60s)');
    try {
        return $mem = uc_cached('catalogo:novo', TTL_CATALOGO, function () {
            $items = uc_items(uc_new_api('courses/' . UC_BRAND));
            if (!$items) throw new Exception('Catálogo novo vazio');
            return array_map('uc_normalize_new_course', $items);
        });
    } catch (Exception $e) {
        uc_cache_set('catalogo:novo:falha', 1, 60);
        throw $e;
    }
}

function uc_catalogo_legado()
{
    return uc_cached('catalogo:legado', TTL_CATALOGO, function () {
        $d = uc_legacy_get('curso?idPais=90');
        return array_map('uc_normalize_legacy_course', is_array($d) ? $d : []);
    });
}

function uc_get_cursos()
{
    try {
        return uc_catalogo_novo();
    } catch (Exception $e) {
        error_log('[uc] catálogo novo falhou: ' . $e->getMessage());
        return uc_catalogo_legado();
    }
}

function uc_find_curso_novo($idCurso)
{
    try {
        foreach (uc_catalogo_novo() as $c) if ($c['idCurso'] === (string) $idCurso) return $c;
    } catch (Exception $e) {
    }
    return null;
}

// ============================== ESTADOS ==============================
function uc_estados_legado($idCurso)
{
    $d = uc_legacy_try('estado?idPais=90&idCurso=' . urlencode($idCurso));
    if (empty($d) && uc_espre($idCurso)) $d = uc_legacy_try('estado?idPais=90&idCurso=' . urlencode(uc_espre($idCurso)));
    $out = [];
    foreach (is_array($d) ? $d : [] as $e) {
        $e['sgEstado'] = isset($e['sgEstado']) ? $e['sgEstado'] : (isset($e['nmEstado']) ? $e['nmEstado'] : null);
        $e['_fonte'] = 'legado';
        $out[] = $e;
    }
    return $out;
}

function uc_legacy_state_id($sigla, $idCurso = null)
{
    $idC = $idCurso ?: 'EGRAD_ADM';
    $list = uc_cached('legado:estados:' . $idC, TTL_LOCALIDADES, function () use ($idC) {
        return uc_legacy_try('estado?idPais=90&idCurso=' . urlencode($idC));
    });
    foreach (is_array($list) ? $list : [] as $e) {
        if (strtoupper((string) $e['nmEstado']) === strtoupper($sigla)) return (int) $e['idEstado'];
    }
    return null;
}

function uc_get_estados($idCurso)
{
    $curso = uc_find_curso_novo($idCurso);
    if ($curso) {
        try {
            $items = uc_cached("estados:$idCurso", TTL_LOCALIDADES, function () use ($curso) {
                return uc_items(uc_new_api('locations/' . UC_BRAND . '/states', [
                    'countryId' => 90,
                    'courseId' => $curso['idCurso'],
                    'modality' => $curso['modalidade'],
                    'courseCategory' => $curso['cdCategoria'],
                ]));
            });
            if ($items) {
                $out = [];
                foreach ($items as $s) $out[] = ['idEstado' => $s['stateCode'], 'sgEstado' => $s['stateCode'], 'nmEstado' => $s['name'], '_fonte' => 'novo'];
                return $out;
            }
        } catch (Exception $e) {
            error_log('[uc] estados novo falhou: ' . $e->getMessage());
        }
    }
    return uc_estados_legado($idCurso);
}

// ============================== POLOS ==============================
function uc_get_polos($idCurso, $idEstado)
{
    $curso = uc_find_curso_novo($idCurso);
    if ($curso && uc_is_sigla($idEstado)) {
        try {
            $items = uc_cached("polos:$idCurso:$idEstado", TTL_LOCALIDADES, function () use ($curso, $idEstado) {
                return uc_items(uc_new_api('campuses/' . UC_BRAND, [
                    'stateCode' => strtolower($idEstado),
                    'courseId' => $curso['idCurso'],
                    'modality' => $curso['modalidade'],
                    'courseCategory' => $curso['cdCategoria'],
                ]));
            });
            if ($items) {
                $out = [];
                foreach ($items as $p) {
                    $out[] = [
                        'idPolo' => $p['campusId'],
                        'nmPolo' => $p['name'],
                        'dsEndereco' => isset($p['address']) ? $p['address'] : null,
                        'nmCidade' => isset($p['cityName']) ? $p['cityName'] : null,
                        'nrTelefone' => isset($p['phone']) ? $p['phone'] : null,
                        'sgEstado' => isset($p['stateCode']) ? $p['stateCode'] : $idEstado,
                        'tpUnidade' => isset($p['campusTypeName']) ? $p['campusTypeName'] : null,
                        '_fonte' => 'novo',
                    ];
                }
                return $out;
            }
        } catch (Exception $e) {
            error_log('[uc] polos novo falhou: ' . $e->getMessage());
        }
    }
    // ---- reserva: gateway antigo
    $idEstadoNum = uc_is_sigla($idEstado) ? uc_legacy_state_id($idEstado, $idCurso) : $idEstado;
    if (!$idEstadoNum) return [];
    $d = uc_legacy_try('polo?idPais=90&idCurso=' . urlencode($idCurso) . '&idEstado=' . urlencode($idEstadoNum));
    if (empty($d) && uc_espre($idCurso)) $d = uc_legacy_try('polo?idPais=90&idCurso=' . urlencode(uc_espre($idCurso)) . '&idEstado=' . urlencode($idEstadoNum));
    $out = [];
    foreach (is_array($d) ? $d : [] as $p) { $p['_fonte'] = 'legado'; $out[] = $p; }
    return $out;
}

// ============================== PREÇO ==============================
function uc_oferta_nova($curso, $idPolo)
{
    return uc_cached('oferta:' . $curso['idCurso'] . ':' . $idPolo, TTL_OFERTA, function () use ($curso, $idPolo) {
        try {
            $o = uc_new_api('courses/' . UC_BRAND . '/offer', ['courseId' => $curso['idCurso'], 'campusId' => $idPolo, 'modality' => $curso['modalidade']]);
            $d = (isset($o['data']) && !isset($o['courseId'])) ? $o['data'] : $o;
            if (isset($d['price']) && $d['price'] !== null) {
                $first = isset($d['firstPaymentAmount']) ? $d['firstPaymentAmount'] : $d['price'];
                $orig = isset($d['originalPrice']) ? $d['originalPrice'] : $d['price'];
                return [
                    'vlPrimeira' => (float) $first,
                    'vlDemais' => (float) $d['price'],
                    'vlDemaisBruto' => (float) $orig,
                    'percentualBolsa' => isset($d['percentual']) ? $d['percentual'] : null,
                    'dsTurno' => (!empty($d['periodName']) && (isset($d['period']) ? $d['period'] : '') !== 'SEM_PERIODO') ? $d['periodName'] : null,
                    'dsPeriodicidade' => 'Mensal',
                    'dsDuracao' => isset($d['duration']) ? $d['duration'] : null,
                    'dtValidadeInicio' => isset($d['beginDate']) ? $d['beginDate'] : null,
                    'dtValidadeFim' => isset($d['endDate']) ? $d['endDate'] : null,
                    'idEstadoLegado' => isset($d['externalStateId']) ? $d['externalStateId'] : (isset($d['stateId']) ? $d['stateId'] : null),
                    'idCursoLegado' => isset($d['externalCourseId']) ? $d['externalCourseId'] : null,
                ];
            }
        } catch (Exception $e) {
            error_log('[uc] offer falhou: ' . $e->getMessage());
        }
        $list = [];
        foreach (uc_items(uc_new_api('courses/' . UC_BRAND . '/offers', ['courseId' => $curso['idCurso'], 'campusId' => $idPolo, 'modality' => $curso['modalidade']])) as $x) {
            if (isset($x['pricing']['recurringAmount'])) $list[] = $x;
        }
        if (!$list) return null;
        usort($list, function ($a, $b) { return $a['pricing']['recurringAmount'] <=> $b['pricing']['recurringAmount']; });
        $best = $list[0];
        $turnos = [];
        foreach ($list as $x) $turnos[] = ['turno' => isset($x['period']['name']) ? $x['period']['name'] : null, 'vlDemais' => $x['pricing']['recurringAmount'], 'vlPrimeira' => isset($x['pricing']['firstPaymentAmount']) ? $x['pricing']['firstPaymentAmount'] : null];
        $p = $best['pricing'];
        return [
            'vlPrimeira' => (float) (isset($p['firstPaymentAmount']) ? $p['firstPaymentAmount'] : $p['recurringAmount']),
            'vlDemais' => (float) $p['recurringAmount'],
            'vlDemaisBruto' => (float) (isset($p['originalAmount']) ? $p['originalAmount'] : $p['recurringAmount']),
            'percentualBolsa' => isset($p['percent']) ? $p['percent'] : null,
            'dsTurno' => !empty($best['period']['display']) ? $best['period']['name'] : null,
            'dsPeriodicidade' => 'Mensal',
            'turnos' => $turnos,
        ];
    });
}

function uc_extract_preco_legado($raw)
{
    if (!is_array($raw)) return null;
    $obj = $raw;
    if (isset($raw[0])) {
        $obj = $raw[0];
        foreach ($raw as $it) if (isset($it['vlPrimeira']) && $it['vlPrimeira'] !== null) { $obj = $it; break; }
    }
    if (!isset($obj['vlPrimeira']) || $obj['vlPrimeira'] === '' || $obj['vlPrimeira'] === null) return null;
    $obj['vlPrimeira'] = (float) $obj['vlPrimeira'];
    $obj['vlDemais'] = (float) (isset($obj['vlDemais']) ? $obj['vlDemais'] : 0);
    $obj['vlDemaisBruto'] = (float) (isset($obj['vlDemaisBruto']) ? $obj['vlDemaisBruto'] : (isset($obj['vlBruto']) ? $obj['vlBruto'] : 0));
    $obj['percentualBolsa'] = isset($obj['percentualBolsa']) ? (float) $obj['percentualBolsa'] : null;
    return $obj;
}

function uc_preco_legado($idCurso, $idPolo)
{
    $ids = array_filter([$idCurso, uc_espre($idCurso)]);
    foreach ($ids as $id) {
        foreach (['curso?idCurso=' . urlencode($id) . '&idPolo=' . urlencode($idPolo), 'polo/' . urlencode($idPolo) . '?idCurso=' . urlencode($id)] as $path) {
            $p = uc_extract_preco_legado(uc_legacy_try($path));
            if ($p) {
                $p['_isSemipresencial'] = ($id !== $idCurso) || strpos($id, 'ESPRE_') === 0;
                return $p;
            }
        }
    }
    return null;
}

function uc_get_preco($idCurso, $idPolo)
{
    $curso = uc_find_curso_novo($idCurso);
    if ($curso) {
        try {
            $p = uc_oferta_nova($curso, $idPolo);
            if ($p) {
                $p['_isSemipresencial'] = $curso['_isSemipresencial'];
                $p['_fonte'] = 'novo';
                return $p;
            }
        } catch (Exception $e) {
            error_log('[uc] preço novo falhou: ' . $e->getMessage());
        }
    }
    $leg = uc_preco_legado($idCurso, $idPolo);
    if ($leg) { $leg['_fonte'] = 'legado'; return $leg; }
    return ['_fallback' => true, '_isSemipresencial' => $curso ? $curso['_isSemipresencial'] : false];
}

// ============================== CONTEÚDO (página do curso) ==============================
/** Junta os blocos self.__next_f.push([1,"..."]) (varredura manual, sem regex gigante) */
function uc_decode_flight($html)
{
    $out = '';
    $needle = 'self.__next_f.push([1,"';
    $pos = 0;
    $n = strlen($html);
    while (($i = strpos($html, $needle, $pos)) !== false) {
        $start = $i + strlen($needle);
        $j = $start;
        while ($j < $n) {
            $ch = $html[$j];
            if ($ch === '\\') { $j += 2; continue; }
            if ($ch === '"') break;
            $j++;
        }
        $piece = json_decode('"' . substr($html, $start, $j - $start) . '"');
        if (is_string($piece)) $out .= $piece;
        $pos = $j + 1;
    }
    return $out;
}

function uc_balanced($s, $start)
{
    $open = $s[$start];
    $close = $open === '{' ? '}' : ']';
    $depth = 0;
    $inStr = false;
    $n = strlen($s);
    for ($i = $start; $i < $n; $i++) {
        $c = $s[$i];
        if ($inStr) {
            if ($c === '\\') { $i++; continue; }
            if ($c === '"') $inStr = false;
            continue;
        }
        if ($c === '"') { $inStr = true; continue; }
        if ($c === $open) $depth++;
        elseif ($c === $close) {
            $depth--;
            if ($depth === 0) return substr($s, $start, $i - $start + 1);
        }
    }
    return null;
}

function uc_section_data($flight, $name)
{
    $i = strpos($flight, '"name":"' . $name . '"');
    if ($i === false) return null;
    $d = strpos($flight, '{"data":', $i);
    if ($d === false || $d - $i > 3000) return null;
    $txt = uc_balanced($flight, $d);
    if (!$txt) return null;
    $j = json_decode($txt, true);
    return isset($j['data']) ? $j['data'] : null;
}

/** Resolve "$56" -> linha "56:T<hex>,<texto>" (tamanho em bytes) ou "56:{...}" */
function uc_resolve_ref($flight, $v)
{
    if (!is_string($v) || !preg_match('/^\$([0-9a-f]+)$/', $v, $m)) return $v;
    $id = $m[1];
    if (preg_match('/(?:^|\n)' . $id . ':T([0-9a-f]+),/', $flight, $mm, PREG_OFFSET_CAPTURE)) {
        $len = hexdec($mm[1][0]);
        $start = $mm[0][1] + strlen($mm[0][0]);
        return substr($flight, $start, $len);
    }
    if (preg_match('/(?:^|\n)' . $id . ':([\[{])/', $flight, $mm, PREG_OFFSET_CAPTURE)) {
        $t = uc_balanced($flight, $mm[1][1]);
        return $t ? json_decode($t, true) : null;
    }
    return null;
}

function uc_rte_text($n)
{
    if (!$n) return '';
    if (is_string($n)) return $n;
    if (isset($n['text'])) return $n['text'];
    $kids = '';
    foreach (isset($n['children']) ? $n['children'] : [] as $k) $kids .= uc_rte_text($k);
    $t = isset($n['type']) ? $n['type'] : '';
    return in_array($t, ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'li'], true) ? $kids . "\n" : $kids;
}

function uc_clean_text($t)
{
    if (!is_string($t)) return '';
    $t = preg_replace('#</(p|li|h\d)>#i', "\n", $t);
    $t = preg_replace('#<br\s*/?>#i', "\n", $t);
    $t = preg_replace('#<[^>]+>#', ' ', $t);
    $t = str_replace('&nbsp;', ' ', $t);
    $t = preg_replace('/([.!?:])(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/u', "$1\n", $t);
    $t = preg_replace('/[ \t]+/', ' ', $t);
    $t = preg_replace('/ *\n */', "\n", $t);
    $t = preg_replace('/\n{2,}/', "\n", $t);
    return trim($t);
}

function uc_parse_course_page($html)
{
    $flight = uc_decode_flight($html);
    $about = uc_section_data($flight, 'section_about_course');
    $area = uc_section_data($flight, 'area_atuacao');
    $faqSec = uc_section_data($flight, 'faq');

    $description = null;
    if ($about && isset($about['main_content']['content'])) {
        $description = uc_clean_text(uc_resolve_ref($flight, $about['main_content']['content'])) ?: null;
    }
    $destaques = [];
    foreach (isset($about['badge']) ? $about['badge'] : [] as $b) if (!empty($b['description'])) $destaques[] = $b['description'];

    $mercado = null;
    if ($area) {
        $ops = [];
        foreach (isset($area['carrousel']) ? $area['carrousel'] : [] as $c) if (!empty($c['title'])) $ops[] = $c['title'];
        $mercado = [
            'titulo' => !empty($area['title']) ? $area['title'] : 'Mercado de Trabalho',
            'texto' => uc_clean_text(uc_resolve_ref($flight, isset($area['description']) ? $area['description'] : '')),
            'oportunidades' => $ops,
        ];
    }

    $faq = [];
    foreach (isset($faqSec['items']) ? $faqSec['items'] : [] as $it) {
        $q = trim(uc_rte_text(isset($it['question_json_rte']) ? $it['question_json_rte'] : null));
        $a = trim(uc_rte_text(isset($it['answer_json_rte']) ? $it['answer_json_rte'] : null));
        if ($q !== '') $faq[] = ['pergunta' => $q, 'resposta' => $a];
    }

    $meta = null;
    if (preg_match('/<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']{20,})["\']/i', $html, $mm)) $meta = html_entity_decode($mm[1], ENT_QUOTES | ENT_HTML5, 'UTF-8');

    return ['description' => $description, 'destaques' => $destaques, 'mercado' => $mercado, 'faq' => $faq, 'metaDescription' => $meta];
}

function uc_pagina_curso($href)
{
    return uc_cached('pagina:' . $href, TTL_CONTEUDO, function () use ($href) {
        $url = strpos($href, 'http') === 0 ? $href : UC_SITE . $href;
        $r = uc_http($url, ['timeout' => 20, 'headers' => ['User-Agent: ' . UC_UA, 'Accept: text/html', 'Accept-Language: pt-BR,pt;q=0.9']]);
        if ($r['status'] !== 200) throw new Exception('Página do curso -> HTTP ' . $r['status']);
        if ($r['url'] && strpos($r['url'], '/cursos/') === false) throw new Exception('Página do curso redirecionou para ' . $r['url']);
        return uc_parse_course_page($r['body']);
    });
}

function uc_dedupe($list)
{
    $seen = [];
    $out = [];
    foreach (is_array($list) ? $list : [] as $s) {
        $k = mb_strtolower(trim((string) $s), 'UTF-8');
        if ($k === '' || isset($seen[$k])) continue;
        $seen[$k] = true;
        $out[] = trim((string) $s);
    }
    return $out;
}

function uc_disc($names)
{
    $o = [];
    foreach ($names as $n) $o[] = ['nmDisciplina' => $n];
    return $o;
}

/** Matriz curricular + pré-requisitos (rota /composition da API nova) */
function uc_composicao_nova($curso)
{
    return uc_cached('composicao:' . $curso['idCurso'], TTL_CONTEUDO, function () use ($curso) {
        $j = uc_new_api('courses/' . UC_BRAND . '/composition', ['courseId' => $curso['idCurso'], 'modality' => $curso['modalidade']]);
        $d = (isset($j['data']) && !isset($j['curriculumMatrix'])) ? $j['data'] : $j;
        $list = isset($d['curriculumMatrix']['disciplinesList']) ? $d['curriculumMatrix']['disciplinesList'] : [];
        $out = [];
        $opt = [];
        foreach ($list as $i => $p) {
            $num = isset($p['periodNumber']) ? $p['periodNumber'] : $i + 1;
            $disc = uc_dedupe(isset($p['disciplines']) ? $p['disciplines'] : []);
            if ($disc) $out[] = ['nrSerieIdeal' => $num, 'dsPeriodo' => !empty($p['periodLabel']) ? $p['periodLabel'] : "{$num}º Módulo", 'disciplinas' => uc_disc($disc)];
            foreach (isset($p['optionalDisciplines']) ? $p['optionalDisciplines'] : [] as $o) $opt[] = $o;
        }
        $opt = uc_dedupe($opt);
        if ($opt) $out[] = ['nrSerieIdeal' => null, 'dsPeriodo' => 'Disciplinas optativas', 'disciplinas' => uc_disc($opt)];
        $reqs = isset($d['requirements']) ? $d['requirements'] : (isset($j['requirements']) ? $j['requirements'] : []);
        $pre = [];
        foreach (is_array($reqs) ? $reqs : [] as $r) {
            if (!empty($r['title'])) $pre[] = $r['title'];
            elseif (!empty($r['description'])) $pre[] = $r['description'];
        }
        return ['matriz' => $out, 'prerequisitos' => uc_dedupe($pre)];
    });
}

function uc_matriz_legada($idCurso)
{
    $d = uc_legacy_try('matriz-curricular?idCurso=' . urlencode($idCurso));
    if (!is_array($d)) return [];
    $out = [];
    foreach ($d as $m) {
        $nomes = [];
        foreach (isset($m['disciplinas']) ? $m['disciplinas'] : [] as $x) $nomes[] = isset($x['nmDisciplina']) ? $x['nmDisciplina'] : '';
        $m['dsPeriodo'] = $m['nrSerieIdeal'] . 'º Módulo';
        $m['disciplinas'] = uc_disc(uc_dedupe($nomes));
        $out[] = $m;
    }
    return $out;
}

function uc_curso_legado($idCurso)
{
    foreach (array_filter([$idCurso, uc_espre($idCurso)]) as $id) {
        $d = uc_legacy_try('curso/' . urlencode($id));
        if (!$d) continue;
        $obj = $d;
        if (isset($d[0])) {
            $obj = $d[0];
            foreach ($d as $x) if (!empty($x['cdUrlCurso'])) { $obj = $x; break; }
        }
        if ($obj) return $obj;
    }
    return null;
}

function uc_get_curso_conteudo($idCurso)
{
    $curso = uc_find_curso_novo($idCurso);
    $fontes = [];
    $dCurso = $curso;
    if (!$dCurso) {
        $leg = uc_curso_legado($idCurso);
        $dCurso = $leg ? uc_normalize_legacy_course($leg) : ['idCurso' => $idCurso];
    }

    $description = null;
    $faq = [];
    $mercado = null;
    $destaques = [];
    if ($curso && !empty($curso['cdUrlCurso'])) {
        try {
            $p = uc_pagina_curso($curso['cdUrlCurso']);
            $description = $p['description'] ?: $p['metaDescription'];
            $faq = $p['faq'];
            $mercado = $p['mercado'];
            $destaques = $p['destaques'];
            $fontes[] = 'pagina:novo';
        } catch (Exception $e) {
            error_log('[uc] página do curso: ' . $e->getMessage());
        }
    }

    $matriz = [];
    $prerequisitos = [];
    if ($curso) {
        try {
            $comp = uc_composicao_nova($curso);
            $matriz = $comp['matriz'];
            $prerequisitos = $comp['prerequisitos'];
        } catch (Exception $e) {
            error_log('[uc] matriz: ' . $e->getMessage());
        }
    }
    if ($matriz) $fontes[] = 'matriz:novo';
    else {
        $matriz = uc_matriz_legada($idCurso);
        if ($matriz) $fontes[] = 'matriz:legado';
    }

    if (!$description) {
        $description = $curso && !empty($curso['descricaoCurta']) ? $curso['descricaoCurta'] : null;
        if (!$description) {
            $leg = uc_curso_legado($idCurso);
            foreach (['dsDescricao', 'dsApresentacao', 'dsEmenta'] as $k) if (!$description && !empty($leg[$k])) $description = $leg[$k];
            if ($description) $fontes[] = 'descricao:legado';
        }
    }

    return [
        'curso' => $dCurso,
        'description' => $description,
        'faq' => $faq,
        'mercado' => $mercado,
        'destaques' => $destaques,
        'prerequisitos' => $prerequisitos,
        'duracao' => isset($dCurso['dsDuracao_real']) ? $dCurso['dsDuracao_real'] : null,
        'videoId' => null,
        'matriz' => $matriz,
        '_fontes' => $fontes,
    ];
}

// ============================== LEAD (gateway antigo) ==============================
function uc_post_interessado($b)
{
    if (!UC_ENVIAR_LEAD) return ['ok' => true, 'skipped' => true, 'motivo' => 'UC_ENVIAR_LEAD desativado'];
    $g = function ($keys) use ($b) { foreach ($keys as $k) if (!empty($b[$k])) return $b[$k]; return ''; };

    $idCurso = (string) $g(['idCurso', 'id_curso']);
    $idPolo = (string) $g(['idPolo', 'id_polo']);
    $nome = (string) $g(['nmCandidato', 'nome']);
    $email = (string) $g(['dsEmail', 'email']);
    $tel = preg_replace('/\D/', '', (string) $g(['nrTelefone', 'whatsapp', 'telefone']));
    if (!$idCurso || !$idPolo || !$nome || !$tel) return ['ok' => false, 'skipped' => true, 'motivo' => 'dados incompletos (curso, polo, nome e telefone são obrigatórios)'];

    $estadoIn = (string) $g(['idEstado', 'id_estado']);
    $idEstado = ctype_digit($estadoIn) ? (int) $estadoIn : null;
    $idCursoLegado = $idCurso;
    $curso = uc_find_curso_novo($idCurso);
    if ($curso) {
        try {
            $o = uc_oferta_nova($curso, $idPolo);
            if (!$idEstado && !empty($o['idEstadoLegado'])) $idEstado = (int) $o['idEstadoLegado'];
            if (!empty($o['idCursoLegado'])) $idCursoLegado = (string) $o['idCursoLegado'];
        } catch (Exception $e) {
        }
    }
    $sg = $g(['sgEstado']) ?: $estadoIn;
    if (!$idEstado && uc_is_sigla($sg)) $idEstado = uc_legacy_state_id($sg, $idCursoLegado);
    if (!$idEstado) return ['ok' => false, 'motivo' => 'não foi possível identificar o estado do polo'];

    $tok = uc_legacy_token();
    $rt = uc_http(UC_LEGACY_CAP . 'candidato/gerarToken', [
        'method' => 'POST',
        'headers' => ['Authorization: Bearer ' . $tok, 'Content-Type: application/json'],
        'body' => json_encode([
            'dsUtmCampaign' => $g(['utm_campaign']) ?: null,
            'dsUtmMedium' => $g(['utm_medium']) ?: null,
            'dsUtmSource' => $g(['utm_source']) ?: null,
            'dsUtmContent' => $g(['utm_content']) ?: null,
            'dsUtmTerm' => $g(['utm_term']) ?: null,
            'dsGclid' => $g(['gclid']) ?: null,
            'cdGoogleId' => null,
            'cdIp' => '',
        ]),
    ]);
    $dt = json_decode($rt['body'], true);
    if ($rt['status'] < 200 || $rt['status'] >= 300 || empty($dt['cdToken'])) return ['ok' => false, 'etapa' => 'gerarToken', 'status' => $rt['status']];

    $H = ['Authorization: bearer ' . $tok, 'Content-Type: application/json'];
    $ri = uc_http(UC_LEGACY_CAP . 'candidato/' . $dt['cdToken'] . '/interessado', [
        'method' => 'PUT',
        'headers' => $H,
        'body' => json_encode([
            'pais' => ['idPais' => 90],
            'curso' => ['idCurso' => $idCursoLegado],
            'estado' => ['idEstado' => $idEstado],
            'polo' => ['idPolo' => (int) $idPolo],
        ]),
    ]);
    $di = json_decode($ri['body'], true);
    if ($ri['status'] < 200 || $ri['status'] >= 300) return ['ok' => false, 'etapa' => 'interessado', 'status' => $ri['status'], 'detalhe' => $di];
    $token2 = !empty($di['cdToken']) ? $di['cdToken'] : $dt['cdToken'];

    $rc = uc_http(UC_LEGACY_CAP . 'candidato/' . $token2 . '/contato', [
        'method' => 'PUT',
        'headers' => $H,
        'body' => json_encode(['nmCandidato' => $nome, 'dsEmail' => $email ?: null, 'nrTelefone' => $tel, 'idOpcaoEnsinoMedio' => null]),
    ]);
    if ($rc['status'] < 200 || $rc['status'] >= 300) return ['ok' => false, 'etapa' => 'contato', 'status' => $rc['status']];

    return ['ok' => true, 'idCandidato' => isset($di['idCandidato']) ? $di['idCandidato'] : null, 'idCurso' => $idCursoLegado, 'idEstado' => $idEstado, 'idPolo' => (int) $idPolo];
}

// ============================== DIAGNÓSTICO ==============================
function uc_diagnostico()
{
    $out = ['quando' => date('c'), 'php' => PHP_VERSION];
    $step = function ($nome, $fn) use (&$out) {
        $t0 = microtime(true);
        try {
            $r = $fn();
            $out[$nome] = array_merge(['ok' => true, 'ms' => (int) ((microtime(true) - $t0) * 1000)], $r);
        } catch (Exception $e) {
            $out[$nome] = ['ok' => false, 'ms' => (int) ((microtime(true) - $t0) * 1000), 'erro' => $e->getMessage()];
        }
    };
    $step('api_nova_catalogo', function () { return ['cursos' => count(uc_catalogo_novo())]; });
    $step('api_nova_estados', function () {
        return ['estados' => count(uc_items(uc_new_api('locations/' . UC_BRAND . '/states', ['countryId' => 90, 'courseId' => 'EGRAD_ADM', 'modality' => 'EAD', 'courseCategory' => 'GRADUACAO'])))];
    });
    $step('api_nova_oferta', function () {
        $c = uc_find_curso_novo('EGRAD_ADM');
        return $c ? ['exemplo' => uc_oferta_nova($c, '423')] : ['aviso' => 'EGRAD_ADM não está no catálogo'];
    });
    $step('pagina_curso', function () {
        $p = uc_pagina_curso('/cursos/graduacao/bacharelado-em-administracao/ead/');
        return ['descricao' => strlen((string) $p['description']), 'faq' => count($p['faq']), 'mercado' => $p['mercado'] ? count($p['mercado']['oportunidades']) : 0];
    });
    $step('gateway_legado', function () {
        uc_legacy_token();
        $d = uc_legacy_get('curso?idPais=90');
        return ['cursos' => is_array($d) ? count($d) : 0];
    });
    $out['envio_lead_unicesumar'] = UC_ENVIAR_LEAD ? 'ativado' : 'desativado';
    $out['cache_dir'] = uc_cache_dir();
    return $out;
}

// ============================== ROTEAMENTO ==============================
if (php_sapi_name() === 'cli' && !empty($GLOBALS['UC_NO_ROUTE'])) return; // usado em testes

$action = isset($_GET['action']) ? $_GET['action'] : null;
$idCurso = isset($_GET['idCurso']) ? (string) $_GET['idCurso'] : null;
$idEstado = isset($_GET['idEstado']) ? (string) $_GET['idEstado'] : null;
$idPolo = isset($_GET['idPolo']) ? (string) $_GET['idPolo'] : null;

try {
    switch ($action) {
        case 'cursos':
            $res = uc_get_cursos();
            break;
        case 'estados':
            if (!$idCurso) throw new Exception('idCurso obrigatório');
            $res = uc_get_estados($idCurso);
            break;
        case 'polos':
            if (!$idCurso || !$idEstado) throw new Exception('idCurso e idEstado obrigatórios');
            $res = uc_get_polos($idCurso, $idEstado);
            break;
        case 'preco':
            if (!$idCurso || !$idPolo) throw new Exception('idCurso e idPolo obrigatórios');
            $res = uc_get_preco($idCurso, $idPolo);
            break;
        case 'cursoConteudo':
            if (!$idCurso) throw new Exception('idCurso obrigatório');
            $res = uc_get_curso_conteudo($idCurso);
            break;
        case 'interessado':
            $body = json_decode(file_get_contents('php://input'), true);
            if (!is_array($body)) throw new Exception('Dados do lead inválidos');
            $res = uc_post_interessado($body);
            break;
        case 'diagnostico':
            $res = uc_diagnostico();
            break;
        case 'limparCache':
            uc_cache_clear();
            $res = ['ok' => true];
            break;
        default:
            http_response_code(400);
            $res = ['error' => 'Ação desconhecida: ' . $action];
    }
    echo json_encode($res, JSON_UNESCAPED_UNICODE);
} catch (Exception $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()], JSON_UNESCAPED_UNICODE);
}
