
/*
 * 实时油价查询
 * 兼容：Surge 6 / Loon
 * 数据源：http://m.qiyoujiage.com/
 * 原作者：RS0485
 * 修改：@keywos
 * 优化：错误处理、地区选择、HTML解析、面板显示
 *
 * 地区优先级：
 * 1. $argument 模块参数
 * 2. $persistentStore 中的 yj
 * 3. 默认 shanxi-3/xian
 *
 * 持久化设置示例：
 * $persistentStore.write("jiangsu/nantong", "yj");
 */

// ==================== 基础配置 ====================

var DEFAULT_REGION = "shanxi-3/xian";
var STORE_KEY = "yj";

var region = DEFAULT_REGION;
var finished = false;

// ==================== 完成处理 ====================

function finish(result) {
    if (finished) return;
    finished = true;
    $done(result || {});
}

// ==================== 地区选择 ====================

function getRegion() {
    var arg = "";

    try {
        if (typeof $argument !== "undefined" && $argument) {
            arg = String($argument).trim();
        }
    } catch (e) {}

    // 参数优先
    if (arg) {
        return normalizeRegion(arg);
    }

    // 其次读取持久化地区
    try {
        var saved = $persistentStore.read(STORE_KEY);

        if (saved && String(saved).trim()) {
            return normalizeRegion(String(saved).trim());
        }
    } catch (e) {
        console.log("读取地区设置失败：" + e);
    }

    return DEFAULT_REGION;
}

// 清理地区路径，防止错误输入
function normalizeRegion(value) {
    value = String(value || "")
        .trim()
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.shtml$/i, "");

    // 只允许拼音路径、数字、下划线和连字符
    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(value)) {
        return DEFAULT_REGION;
    }

    return value;
}

// ==================== HTML 清理 ====================

function decodeHTML(str) {
    return String(str || "")
        .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'");
}

function stripHTML(str) {
    return decodeHTML(
        String(str || "")
            .replace(/<script[\s\S]*?<\/script>/gi, "")
            .replace(/<style[\s\S]*?<\/style>/gi, "")
            .replace(/<[^>]+>/g, " ")
    ).replace(/\s+/g, " ").trim();
}

// ==================== 油价解析 ====================

function parsePrices(html) {
    var prices = [];

    // 优先按照每个 dl 区块提取
    var dlReg = /<dl\b[^>]*>([\s\S]*?)<\/dl>/gi;
    var block;

    while ((block = dlReg.exec(html)) !== null) {
        var content = block[1];

        var dtMatch = content.match(/<dt\b[^>]*>([\s\S]*?)<\/dt>/i);
        var ddMatch = content.match(/<dd\b[^>]*>([\s\S]*?)<\/dd>/i);

        if (!dtMatch || !ddMatch) continue;

        var name = stripHTML(dtMatch[1]);
        var value = stripHTML(ddMatch[1]);

        if (!name || !value) continue;

        if (!/油/.test(name)) continue;

        // 提取价格数字
        var priceMatch = value.match(/(\d+(?:\.\d+)?)/);

        if (!priceMatch) continue;

        prices.push({
            name: name,
            value: priceMatch[1]
        });
    }

    // 兼容原网页结构：当 dl 解析不到时使用备用正则
    if (prices.length === 0) {
        var reg = /<dt[^>]*>([\s\S]*?油[\s\S]*?)<\/dt>[\s\S]*?<dd[^>]*>([\s\S]*?)<\/dd>/gi;
        var match;

        while ((match = reg.exec(html)) !== null) {
            var name2 = stripHTML(match[1]);
            var value2 = stripHTML(match[2]);
            var number = value2.match(/(\d+(?:\.\d+)?)/);

            if (name2 && number) {
                prices.push({
                    name: name2,
                    value: number[1]
                });
            }
        }
    }

    return prices;
}

// ==================== 调价趋势解析 ====================

function parseAdjustment(html) {
    var result = {
        date: "暂无",
        trend: "—",
        value: "暂无调价信息"
    };

    var match = html.match(
        /<div\s+class=["']tishi["'][^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>\s*<br\s*\/?>\s*([\s\S]*?)<br\s*\/?>/i
    );

    if (!match) return result;

    var dateText = stripHTML(match[1]);
    var valueText = stripHTML(match[2]);

    // 提取日期
    var dateMatch = dateText.match(/(\d{1,2}月\d{1,2}日)/);

    if (dateMatch) {
        result.date = dateMatch[1];
    } else if (dateText) {
        result.date = dateText;
    }

    // 判断调价方向
    if (/下调|下跌|下降/.test(valueText)) {
        result.trend = "↓";
    } else if (/上调|上涨|上升/.test(valueText)) {
        result.trend = "↑";
    } else {
        result.trend = "—";
    }

    // 提取元/升区间
    var range = valueText.match(
        /(\d+(?:\.\d+)?)\s*元\/升\s*[-—至到]\s*(\d+(?:\.\d+)?)\s*元\/升/
    );

    if (range) {
        result.value = range[1] + "-" + range[2] + " 元/L";
    } else {
        // 兼容元/吨
        var ton = valueText.match(/[\d.]+\s*元\/吨/);

        if (ton) {
            result.value = ton[0];
        } else if (valueText) {
            result.value = valueText;
        }
    }

    return result;
}

// ==================== 时间格式 ====================

function getUpdateTime() {
    var date = new Date();

    function pad(n) {
        return n < 10 ? "0" + n : String(n);
    }

    return (
        date.getFullYear() + "-" +
        pad(date.getMonth() + 1) + "-" +
        pad(date.getDate()) + " " +
        pad(date.getHours()) + ":" +
        pad(date.getMinutes())
    );
}

// ==================== 面板显示 ====================

function showError(message) {
    console.log("[油价查询] " + message);

    finish({
        title: "实时油价查询失败",
        content:
            "地区：" + region + "\n" +
            "错误：" + message + "\n" +
            "请稍后重试",
        icon: "exclamationmark.triangle"
    });
}

function showPrices(prices, adjustment) {
    var lines = [];

    for (var i = 0; i < prices.length; i++) {
        lines.push(
            prices[i].name + "  " +
            prices[i].value + " 元/L"
        );
    }

    var trend = adjustment.trend;

    lines.push("--------------------");
    lines.push(
        "下次调价：" +
        adjustment.date + " " +
        trend + " " +
        adjustment.value
    );

    lines.push("--------------------");
    lines.push("地区：" + region);
    lines.push("更新时间：" + getUpdateTime());

    var body = {
        title: "实时油价信息",
        content: lines.join("\n"),
        icon: "fuelpump.fill"
    };

    console.log("[油价查询] 成功：" + region);

    finish(body);
}

// ==================== 主程序 ====================

try {
    region = getRegion();

    var queryURL =
        "http://m.qiyoujiage.com/" +
        region +
        ".shtml";

    console.log("[油价查询] 请求地址：" + queryURL);

    $httpClient.get({
        url: queryURL,
        headers: {
            "Referer": "http://m.qiyoujiage.com/",
            "User-Agent":
                "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
                "AppleWebKit/605.1.15 (KHTML, like Gecko) " +
                "Version/17.0 Mobile/15E148 Safari/604.1",
            "Accept":
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        }
    }, function(error, response, data) {

        if (finished) return;

        try {
            if (error) {
                showError("网络请求失败：" + error);
                return;
            }

            if (!response || response.status < 200 || response.status >= 300) {
                showError(
                    "HTTP 状态异常：" +
                    (response ? response.status : "无响应")
                );
                return;
            }

            if (!data || typeof data !== "string") {
                showError("网页返回内容为空或格式异常");
                return;
            }

            // 防止请求到错误页面
            if (/404|页面不存在|访问频繁/.test(data.slice(0, 3000))) {
                console.log("[油价查询] 返回内容可能不是正常油价页面");
            }

            var prices = parsePrices(data);

            if (prices.length !== 4) {
                console.log(
                    "[油价查询] 价格解析数量异常：" +
                    prices.length
                );

                showError(
                    "价格解析失败，获取到 " +
                    prices.length +
                    " 项，预期为 4 项。可能是网站页面结构发生变化。"
                );

                return;
            }

            var adjustment = parseAdjustment(data);

            showPrices(prices, adjustment);

        } catch (e) {
            showError("数据处理异常：" + e);
        }
    });

} catch (e) {
    showError("脚本执行异常：" + e);
}
