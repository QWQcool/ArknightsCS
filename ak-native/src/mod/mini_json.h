// mini_json.h — Self-contained C++20 recursive-descent JSON parser & serializer
// ============================================================================
// Zero external dependencies. Supports UTF-8, \uXXXX escapes (including UTF-16
// surrogate pairs for CJK/emoji), int64/double preservation, arrays & objects.
// ============================================================================
#pragma once

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <utility>
#include <vector>

namespace ak::json {

enum class Type {
    Null,
    Bool,
    Int,
    Double,
    String,
    Array,
    Object,
};

struct Value;
using Array  = std::vector<Value>;
using Object = std::map<std::string, Value>;

struct Value {
    Type        type  = Type::Null;
    bool        b_val = false;
    int64_t     i_val = 0;
    double      d_val = 0.0;
    std::string s_val;
    Array       a_val;
    Object      o_val;

    Value() = default;
    Value(std::nullptr_t) : type(Type::Null) {}
    Value(bool b) : type(Type::Bool), b_val(b) {}
    Value(int v) : type(Type::Int), i_val(v), d_val((double)v) {}
    Value(int64_t v) : type(Type::Int), i_val(v), d_val((double)v) {}
    Value(uint64_t v) : type(Type::Int), i_val((int64_t)v), d_val((double)v) {}
    Value(double v) : type(Type::Double), i_val(0), d_val(v) {}
    Value(float v) : type(Type::Double), i_val(0), d_val((double)v) {}
    Value(const char *s) : type(Type::String), s_val(s ? s : "") {}
    Value(std::string s) : type(Type::String), s_val(std::move(s)) {}
    Value(Array a) : type(Type::Array), a_val(std::move(a)) {}
    Value(Object o) : type(Type::Object), o_val(std::move(o)) {}

    static Value MakeNull()   { return Value(); }
    static Value MakeArray()  { Value v; v.type = Type::Array;  return v; }
    static Value MakeObject() { Value v; v.type = Type::Object; return v; }

    bool IsNull()   const { return type == Type::Null; }
    bool IsBool()   const { return type == Type::Bool; }
    bool IsInt()    const { return type == Type::Int; }
    bool IsNumber() const { return type == Type::Int || type == Type::Double; }
    bool IsString() const { return type == Type::String; }
    bool IsArray()  const { return type == Type::Array; }
    bool IsObject() const { return type == Type::Object; }

    bool AsBool(bool def = false) const {
        if (type == Type::Bool) return b_val;
        if (type == Type::Int) return i_val != 0;
        return def;
    }
    int64_t AsInt64(int64_t def = 0) const {
        if (type == Type::Int) return i_val;
        if (type == Type::Double) {
            // Exact IEEE-754 bounds for double -> int64_t: [-2^63, 2^63)
            if (!std::isfinite(d_val) || d_val < -9223372036854775808.0 || d_val >= 9223372036854775808.0)
                return def;
            return (int64_t)d_val;
        }
        if (type == Type::Bool) return b_val ? 1 : 0;
        return def;
    }
    int AsInt(int def = 0) const {
        int64_t v = AsInt64((int64_t)def);
        if (v < (int64_t)INT32_MIN || v > (int64_t)INT32_MAX) return def;
        return (int)v;
    }
    double AsDouble(double def = 0.0) const {
        if (type == Type::Double) return std::isfinite(d_val) ? d_val : def;
        if (type == Type::Int) return (double)i_val;
        return def;
    }
    float AsFloat(float def = 0.0f) const { return (float)AsDouble(def); }
    std::string AsString(const std::string &def = "") const {
        if (type == Type::String) return s_val;
        if (type == Type::Int) return std::to_string(i_val);
        if (type == Type::Bool) return b_val ? "true" : "false";
        return def;
    }

    Value &operator[](const std::string &key) {
        if (type != Type::Object) {
            type = Type::Object;
            o_val.clear();
        }
        return o_val[key];
    }

    void Push(Value v) {
        if (type != Type::Array) {
            type = Type::Array;
            a_val.clear();
        }
        a_val.push_back(std::move(v));
    }

    const Value *Find(const std::string &key) const {
        if (type != Type::Object) return nullptr;
        auto it = o_val.find(key);
        return (it != o_val.end()) ? &it->second : nullptr;
    }

    bool Has(const std::string &key) const { return Find(key) != nullptr; }

    std::string GetString(const std::string &key, const std::string &def = "") const {
        const Value *v = Find(key);
        return (v && !v->IsNull()) ? v->AsString(def) : def;
    }
    int64_t GetInt64(const std::string &key, int64_t def = 0) const {
        const Value *v = Find(key);
        return (v && v->IsNumber()) ? v->AsInt64(def) : def;
    }
    int GetInt(const std::string &key, int def = 0) const {
        const Value *v = Find(key);
        return (v && v->IsNumber()) ? v->AsInt(def) : def;
    }
    double GetDouble(const std::string &key, double def = 0.0) const {
        const Value *v = Find(key);
        return (v && v->IsNumber()) ? v->AsDouble(def) : def;
    }
    float GetFloat(const std::string &key, float def = 0.0f) const {
        return (float)GetDouble(key, def);
    }
    bool GetBool(const std::string &key, bool def = false) const {
        const Value *v = Find(key);
        return (v && (v->IsBool() || v->IsInt())) ? v->AsBool(def) : def;
    }
    const Array *GetArray(const std::string &key) const {
        const Value *v = Find(key);
        return (v && v->IsArray()) ? &v->a_val : nullptr;
    }
    const Object *GetObj(const std::string &key) const {
        const Value *v = Find(key);
        return (v && v->IsObject()) ? &v->o_val : nullptr;
    }
};

namespace detail {

inline void AppendUtf8(std::string &out, uint32_t cp) {
    if (cp <= 0x7Fu) {
        out.push_back((char)cp);
    } else if (cp <= 0x7FFu) {
        out.push_back((char)(0xC0u | (cp >> 6)));
        out.push_back((char)(0x80u | (cp & 0x3Fu)));
    } else if (cp <= 0xFFFFu) {
        out.push_back((char)(0xE0u | (cp >> 12)));
        out.push_back((char)(0x80u | ((cp >> 6) & 0x3Fu)));
        out.push_back((char)(0x80u | (cp & 0x3Fu)));
    } else if (cp <= 0x10FFFFu) {
        out.push_back((char)(0xF0u | (cp >> 18)));
        out.push_back((char)(0x80u | ((cp >> 12) & 0x3Fu)));
        out.push_back((char)(0x80u | ((cp >> 6) & 0x3Fu)));
        out.push_back((char)(0x80u | (cp & 0x3Fu)));
    } else {
        out.append("\xEF\xBF\xBD");
    }
}

class Parser {
public:
    explicit Parser(const std::string &src) : s_(src) {
        if (s_.size() >= 3 &&
            (unsigned char)s_[0] == 0xEF &&
            (unsigned char)s_[1] == 0xBB &&
            (unsigned char)s_[2] == 0xBF) {
            pos_ = 3;
        }
    }

    bool ParseRoot(Value &out, std::string *err) {
        SkipWs();
        if (!ParseValue(out, 0)) {
            if (err) *err = err_.empty() ? "JSON parse error" : err_;
            return false;
        }
        SkipWs();
        if (pos_ != s_.size()) {
            if (err) *err = "Trailing characters after JSON root";
            return false;
        }
        return true;
    }

private:
    const std::string &s_;
    size_t             pos_ = 0;
    std::string        err_;

    void SkipWs() {
        while (pos_ < s_.size()) {
            char c = s_[pos_];
            if (c == ' ' || c == '\t' || c == '\r' || c == '\n') ++pos_;
            else break;
        }
    }

    bool Fail(const char *msg) {
        if (err_.empty()) {
            err_ = std::string(msg) + " at offset " + std::to_string(pos_);
        }
        return false;
    }

    bool ParseHex4(uint32_t &out) {
        if (pos_ + 4 > s_.size()) return Fail("Truncated \\u escape");
        uint32_t v = 0;
        for (int i = 0; i < 4; ++i) {
            char c = s_[pos_++];
            v <<= 4;
            if (c >= '0' && c <= '9') v |= (uint32_t)(c - '0');
            else if (c >= 'a' && c <= 'f') v |= (uint32_t)(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') v |= (uint32_t)(c - 'A' + 10);
            else return Fail("Invalid hex digit in \\u escape");
        }
        out = v;
        return true;
    }

    bool ParseString(std::string &out) {
        if (pos_ >= s_.size() || s_[pos_] != '"') return Fail("Expected '\"'");
        ++pos_;
        out.clear();
        while (pos_ < s_.size()) {
            char c = s_[pos_++];
            if (c == '"') return true;
            if (c == '\\') {
                if (pos_ >= s_.size()) return Fail("Unterminated escape");
                char e = s_[pos_++];
                switch (e) {
                case '"':  out.push_back('"');  break;
                case '\\': out.push_back('\\'); break;
                case '/':  out.push_back('/');  break;
                case 'b':  out.push_back('\b'); break;
                case 'f':  out.push_back('\f'); break;
                case 'n':  out.push_back('\n'); break;
                case 'r':  out.push_back('\r'); break;
                case 't':  out.push_back('\t'); break;
                case 'u': {
                    uint32_t cp = 0;
                    if (!ParseHex4(cp)) return false;
                    if (cp >= 0xD800u && cp <= 0xDBFFu) {
                        if (pos_ + 2 <= s_.size() && s_[pos_] == '\\' && s_[pos_ + 1] == 'u') {
                            size_t saved = pos_;
                            pos_ += 2;
                            uint32_t lo = 0;
                            if (ParseHex4(lo) && lo >= 0xDC00u && lo <= 0xDFFFu) {
                                cp = 0x10000u + (((cp - 0xD800u) << 10) | (lo - 0xDC00u));
                            } else {
                                pos_ = saved;
                            }
                        }
                    }
                    AppendUtf8(out, cp);
                    break;
                }
                default:
                    return Fail("Unknown string escape");
                }
            } else {
                out.push_back(c);
            }
        }
        return Fail("Unterminated string");
    }

    bool ParseNumber(Value &out) {
        size_t start = pos_;
        bool neg = false;
        if (pos_ < s_.size() && s_[pos_] == '-') { neg = true; ++pos_; }
        if (pos_ >= s_.size() || s_[pos_] < '0' || s_[pos_] > '9')
            return Fail("Invalid number");

        uint64_t intPart = 0;
        bool overflow = false;
        while (pos_ < s_.size() && s_[pos_] >= '0' && s_[pos_] <= '9') {
            uint64_t d = (uint64_t)(s_[pos_] - '0');
            if (intPart > (UINT64_MAX - d) / 10ULL) overflow = true;
            else intPart = intPart * 10ULL + d;
            ++pos_;
        }

        bool isFloat = false;
        double fracVal = 0.0;
        if (pos_ < s_.size() && s_[pos_] == '.') {
            isFloat = true;
            ++pos_;
            if (pos_ >= s_.size() || s_[pos_] < '0' || s_[pos_] > '9')
                return Fail("Invalid fractional number");
            double scale = 0.1;
            while (pos_ < s_.size() && s_[pos_] >= '0' && s_[pos_] <= '9') {
                fracVal += (double)(s_[pos_] - '0') * scale;
                scale *= 0.1;
                ++pos_;
            }
        }

        int expVal = 0;
        if (pos_ < s_.size() && (s_[pos_] == 'e' || s_[pos_] == 'E')) {
            isFloat = true;
            ++pos_;
            bool expNeg = false;
            if (pos_ < s_.size() && (s_[pos_] == '+' || s_[pos_] == '-')) {
                expNeg = (s_[pos_] == '-');
                ++pos_;
            }
            if (pos_ >= s_.size() || s_[pos_] < '0' || s_[pos_] > '9')
                return Fail("Invalid exponent");
            while (pos_ < s_.size() && s_[pos_] >= '0' && s_[pos_] <= '9') {
                if (expVal < 10000) expVal = expVal * 10 + (s_[pos_] - '0');
                ++pos_;
            }
            if (expNeg) expVal = -expVal;
        }

        if (!isFloat && !overflow) {
            if (!neg && intPart <= (uint64_t)INT64_MAX) {
                out = Value((int64_t)intPart);
                return true;
            }
            if (neg && intPart <= (uint64_t)INT64_MAX) {
                out = Value(-(int64_t)intPart);
                return true;
            }
            if (neg && intPart == (uint64_t)INT64_MAX + 1ULL) {
                out = Value(INT64_MIN);
                return true;
            }
        }

        // Locale-independent fallback double computation
        double val = 0.0;
        if (!overflow) {
            val = (double)intPart + fracVal;
            if (expVal != 0) val *= std::pow(10.0, (double)expVal);
            if (neg) val = -val;
        } else {
            std::string tok = s_.substr(start, pos_ - start);
            val = std::strtod(tok.c_str(), nullptr);
        }
        if (!std::isfinite(val))
            return Fail("Number out of range");
        out = Value(val);
        return true;
    }

    bool ParseValue(Value &out, int depth) {
        if (depth > 64) return Fail("Maximum nesting depth exceeded");
        SkipWs();
        if (pos_ >= s_.size()) return Fail("Unexpected end of JSON");

        char c = s_[pos_];
        if (c == '"') {
            std::string str;
            if (!ParseString(str)) return false;
            out = Value(std::move(str));
            return true;
        }
        if (c == '{') {
            ++pos_;
            Value obj = Value::MakeObject();
            SkipWs();
            if (pos_ < s_.size() && s_[pos_] == '}') {
                ++pos_;
                out = std::move(obj);
                return true;
            }
            for (;;) {
                SkipWs();
                std::string key;
                if (!ParseString(key)) return false;
                SkipWs();
                if (pos_ >= s_.size() || s_[pos_] != ':') return Fail("Expected ':'");
                ++pos_;
                Value elem;
                if (!ParseValue(elem, depth + 1)) return false;
                obj.o_val[std::move(key)] = std::move(elem);
                SkipWs();
                if (pos_ < s_.size() && s_[pos_] == ',') { ++pos_; continue; }
                if (pos_ < s_.size() && s_[pos_] == '}') { ++pos_; break; }
                return Fail("Expected ',' or '}'");
            }
            out = std::move(obj);
            return true;
        }
        if (c == '[') {
            ++pos_;
            Value arr = Value::MakeArray();
            SkipWs();
            if (pos_ < s_.size() && s_[pos_] == ']') {
                ++pos_;
                out = std::move(arr);
                return true;
            }
            for (;;) {
                Value elem;
                if (!ParseValue(elem, depth + 1)) return false;
                arr.a_val.push_back(std::move(elem));
                SkipWs();
                if (pos_ < s_.size() && s_[pos_] == ',') { ++pos_; continue; }
                if (pos_ < s_.size() && s_[pos_] == ']') { ++pos_; break; }
                return Fail("Expected ',' or ']'");
            }
            out = std::move(arr);
            return true;
        }
        if (c == 't' && s_.compare(pos_, 4, "true") == 0) {
            pos_ += 4;
            out = Value(true);
            return true;
        }
        if (c == 'f' && s_.compare(pos_, 5, "false") == 0) {
            pos_ += 5;
            out = Value(false);
            return true;
        }
        if (c == 'n' && s_.compare(pos_, 4, "null") == 0) {
            pos_ += 4;
            out = Value::MakeNull();
            return true;
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            return ParseNumber(out);
        }
        return Fail("Unexpected token");
    }
};

inline void DumpString(const std::string &s, std::string &out) {
    out.push_back('"');
    for (unsigned char c : s) {
        switch (c) {
        case '"':  out.append("\\\""); break;
        case '\\': out.append("\\\\"); break;
        case '\b': out.append("\\b");  break;
        case '\f': out.append("\\f");  break;
        case '\n': out.append("\\n");  break;
        case '\r': out.append("\\r");  break;
        case '\t': out.append("\\t");  break;
        default:
            if (c < 0x20u) {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", (unsigned)c);
                out.append(buf);
            } else {
                out.push_back((char)c);
            }
            break;
        }
    }
    out.push_back('"');
}

inline void DumpValue(const Value &v, std::string &out) {
    switch (v.type) {
    case Type::Null:
        out.append("null");
        break;
    case Type::Bool:
        out.append(v.b_val ? "true" : "false");
        break;
    case Type::Int:
        out.append(std::to_string(v.i_val));
        break;
    case Type::Double: {
        if (!std::isfinite(v.d_val)) {
            out.append("null");
        } else {
            char buf[64];
            std::snprintf(buf, sizeof(buf), "%.6g", v.d_val);
            out.append(buf);
        }
        break;
    }
    case Type::String:
        DumpString(v.s_val, out);
        break;
    case Type::Array: {
        out.push_back('[');
        for (size_t i = 0; i < v.a_val.size(); ++i) {
            if (i > 0) out.push_back(',');
            DumpValue(v.a_val[i], out);
        }
        out.push_back(']');
        break;
    }
    case Type::Object: {
        out.push_back('{');
        bool first = true;
        for (const auto &[k, val] : v.o_val) {
            if (!first) out.push_back(',');
            first = false;
            DumpString(k, out);
            out.push_back(':');
            DumpValue(val, out);
        }
        out.push_back('}');
        break;
    }
    }
}

} // namespace detail

inline bool Parse(const std::string &input, Value &out, std::string *err = nullptr) {
    detail::Parser parser(input);
    return parser.ParseRoot(out, err);
}

inline std::string Dump(const Value &v) {
    std::string out;
    out.reserve(128);
    detail::DumpValue(v, out);
    return out;
}

} // namespace ak::json
