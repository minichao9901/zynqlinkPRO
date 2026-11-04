// Offline research harness; no transport, board, service, or product-profile changes.
#pragma once

struct StreamSite {
    StaticEntry entry;
    std::string function, file;
    uint64_t records=0, executed=0, not_taken=0, unknown=0, cycles=0;
};

// Canonical PC/execution-state/cycle transcript, independent of static IDs.
void stream_digest_row(std::vector<uint8_t>& bytes, uint32_t pc, uint8_t state, uint64_t cycles) {
    const size_t start=bytes.size(); bytes.resize(start+13);
    std::memcpy(bytes.data()+start,&pc,4);
    bytes[start+4]=state;
    std::memcpy(bytes.data()+start+5,&cycles,8);
}

template<bool Fast> class StreamStatisticsT final : public NativeVisitor {
public:
    NativeImage& image;
    Tracker tracker;
    ReplayDigest transcript;
    FastSha256 execution;
    bool digest_enabled;
    uint64_t instructions=0, executed=0, not_taken=0, unknown=0, runs=0, events=0, ranges=0;
    uint64_t deferred_peak=0;
    std::map<uint32_t,StreamSite> sites;
    struct Plan {
        struct Span { size_t begin,count; bool linear; };
        std::vector<StreamSite*> entries;
        std::vector<uint32_t> unknown_prefix;
        std::vector<Span> spans;
        uint64_t occurrences=0,tail_not_taken=0,tail_cycles=0;
    };
    std::unordered_map<uint64_t,Plan> plans;
    struct Segment { Plan* plan; };
    std::vector<Segment> pending;
    uint32_t pending_offset=0, pending_cycles=0;
    uint8_t pending_executed=0;
    std::vector<uint8_t> digest_bytes;
    std::vector<std::unique_ptr<Plan*[]>> dense_pages;
    struct Group { std::vector<Plan*> parts; Plan merged; };
    std::unordered_map<uint64_t,std::vector<std::unique_ptr<Group>>> groups;
    bool fuse_groups=false;
    size_t group_count=0;
    uint64_t pending_hash=1469598103934665603ull;


    StreamStatisticsT(NativeImage& img,bool digest) : image(img),digest_enabled(digest) {
        if constexpr(!Fast)return; // Keep the ETMv4 hot path compiled without the new cache branches.
        const char* dense=std::getenv("ETM_EXPERIMENT_STREAM_DENSE_SITES");
        if(dense && std::strcmp(dense,"1")==0)dense_pages.resize(32768);
        const char* fuse=std::getenv("ETM_EXPERIMENT_STREAM_GROUP_PLANS");
        fuse_groups=fuse && std::strcmp(fuse,"1")==0;
    }
    static void prepare_plan(Plan& value) {
        value.unknown_prefix.push_back(0);
        for(auto* site:value.entries)value.unknown_prefix.push_back(value.unknown_prefix.back()+(site->entry.predicated!=0));
        for(size_t n=0;n<value.entries.size();) {
            size_t end=n+1;const auto& first=*value.entries[n];
            const bool linear=first.entry.flow==kFlowLinear;
            if(linear)while(end<value.entries.size()) {
                const auto& next=*value.entries[end];
                if(first.function!=next.function || first.file!=next.file
                    || first.entry.flags!=next.entry.flags || first.entry.line!=next.entry.line)break;
                ++end;if(next.entry.flow!=kFlowLinear)break;
            }
            value.spans.push_back({n,end-n,linear});n=end;
        }
    }
    Plan& group_plan() {
        auto& bucket=groups[pending_hash];
        for(auto& group:bucket) {
            if(group->parts.size()!=pending.size())continue;
            bool same=true;
            for(size_t n=0;n<pending.size();++n)if(group->parts[n]!=pending[n].plan){same=false;break;}
            if(same)return group->merged;
        }
        if(group_count>=65536)fail(kExitIo,"Experimental composite-plan limit exceeded");
        auto group=std::make_unique<Group>();
        for(auto part:pending) {
            group->parts.push_back(part.plan);
            group->merged.entries.insert(group->merged.entries.end(),part.plan->entries.begin(),part.plan->entries.end());
        }
        prepare_plan(group->merged);bucket.push_back(std::move(group));++group_count;
        return bucket.back()->merged;
    }
    Plan& plan(uint64_t start,uint64_t end,uint32_t payload) {
        if (start>UINT32_MAX || end>UINT32_MAX || end<=start || !payload)
            fail(kExitInput,"Invalid online code range");
        Plan** dense_slot=nullptr;
        if constexpr(Fast) if(payload==1 && !(start&1) && !dense_pages.empty()) {
            auto& page=dense_pages[size_t(start>>17)];
            if(!page)page.reset(new Plan*[65536]());
            dense_slot=&page[(start>>1)&65535];
            if(*dense_slot) {
                const auto& entry=(*dense_slot)->entries.front()->entry;
                if(uint64_t(entry.pc)+entry.size==end)return **dense_slot;
            }
        }
        const uint64_t key=(start<<32)|end;
        auto found=plans.find(key);
        if(found!=plans.end()) {
            if(found->second.entries.size()!=payload)fail(kExitConsistency,"Online payload mismatch");
            if(dense_slot)*dense_slot=&found->second;
            return found->second;
        }
        if(plans.size()>=65536)fail(kExitIo,"Experimental online range limit exceeded");
        uint64_t pc=start;
        bool missing=false;
        while(pc<end) {
            auto it=sites.find(uint32_t(pc));
            if(it==sites.end()) { missing=true;break; }
            pc+=it->second.entry.size;
        }
        if(missing) {
            // Only code bytes/ELF/DWARF are read here. No future trace or prescan.
            const StaticDict part=image.dictionary({{uint32_t(start),uint32_t(end),payload}});
            for(const auto& e:part.entries) if(!sites.count(e.pc)) {
                if(sites.size()>=1000000)fail(kExitIo,"Experimental online static-site limit exceeded");
                StreamSite site;site.entry=e;site.entry.id=uint32_t(sites.size());
                site.function=part.text(e,0);site.file=part.text(e,1);
                sites.emplace(e.pc,std::move(site));
            }
        }
        Plan value;pc=start;
        while(pc<end) {
            auto it=sites.find(uint32_t(pc));
            if(it==sites.end())fail(kExitConsistency,"Online static dictionary missing PC");
            value.entries.push_back(&it->second);pc+=it->second.entry.size;
        }
        if(pc!=end || value.entries.size()!=payload)fail(kExitConsistency,"Online static range mismatch");
        prepare_plan(value);
        auto& result=plans.emplace(key,std::move(value)).first->second;
        if(dense_slot)*dense_slot=&result;
        return result;
    }

    void on_range(uint32_t offset,uint64_t start,uint64_t end,uint32_t payload,uint8_t tail,uint32_t cycles) override {
        if(digest_enabled)transcript.on_range(offset,start,end,payload,tail,cycles);
        ++ranges;
        if(!pending.empty()) {
            const auto& previous=pending.back().plan->entries.back()->entry;
            const uint8_t code=previous.predicated?2:(pending_executed?0:1);
            if(offset!=pending_offset || code!=0 || pending_cycles)flush();
        }
        auto& current=plan(start,end,payload);
        if(pending.empty()){pending_offset=offset;if constexpr(Fast)pending_hash=1469598103934665603ull;}
        if constexpr(Fast)if(fuse_groups)pending_hash=(pending_hash^uint64_t(reinterpret_cast<uintptr_t>(&current)))*1099511628211ull;
        pending.push_back({&current});pending_executed=tail;pending_cycles=cycles;
        deferred_peak=std::max<uint64_t>(deferred_peak,pending.size());
        if(pending.size()>1000000)fail(kExitIo,"Online pending-range limit exceeded");
    }
    void on_cycle(uint32_t offset,uint32_t cycles,uint32_t payload) override {
        if(digest_enabled)transcript.on_cycle(offset,cycles,payload);
        if(!pending.empty()) { pending_cycles+=cycles;flush(); }
    }
    void on_event(uint16_t type,uint32_t offset,uint32_t payload,uint64_t start,uint64_t end,uint32_t flags,const std::string& text) override {
        if(digest_enabled)transcript.on_event(type,offset,payload,start,end,flags,text);
        flush();++events;tracker.feed_event(type,flags,payload,end);
    }
    void on_other(uint16_t type,uint32_t offset) override {
        if(digest_enabled)transcript.on_other(type,offset);flush();
    }
    void on_packet(uint32_t offset,uint32_t size,uint32_t type,const uint8_t* raw) override {
        if(digest_enabled)transcript.on_packet(offset,size,type,raw);
    }
    void flush() {
        if(pending.empty())return;
        digest_bytes.clear();++runs;
        if constexpr(Fast)if(fuse_groups && pending.size()>1) {
            auto& merged=group_plan();pending.clear();pending.push_back({&merged});
        }
        for(size_t segment=0;segment<pending.size();++segment) {
            auto& current=*pending[segment].plan;
            const auto& entries=current.entries;
            const bool last_segment=segment+1==pending.size();
            const auto& tail=entries.back()->entry;
            const bool not_executed=last_segment && !tail.predicated && !pending_executed;
            const uint64_t cycles=last_segment?pending_cycles:0;
            ++current.occurrences;current.tail_not_taken+=not_executed;current.tail_cycles+=cycles;
            instructions+=entries.size();unknown+=current.unknown_prefix.back();
            executed+=entries.size()-current.unknown_prefix.back()-not_executed;not_taken+=not_executed;
            auto feed_one=[&](size_t index) {
                auto& site=*entries[index];const auto& e=site.entry;
                const bool last=last_segment && index+1==entries.size();
                const uint8_t state=e.predicated?2:(last?(pending_executed?0:1):0);
                tracker.feed_instruction(site.function,site.file,(e.flags&4)!=0,(e.flags&8)!=0,e.line,
                    state,e.flow,e.pc,e.size,last?cycles:0,e.id);
            };
            auto batch=[&](size_t begin,size_t count) {
                const bool is_tail_span=last_segment && begin+count==entries.size();
                const auto& first=*entries[begin];const auto& last=entries[begin+count-1]->entry;
                const uint64_t unknown_count=current.unknown_prefix[begin+count]-current.unknown_prefix[begin];
                const uint8_t last_state=last.predicated?2:((is_tail_span&&!pending_executed)?1:0);
                return tracker.feed_linear_span(first.function,first.entry.id,count,unknown_count,
                    is_tail_span?not_executed:0,last.pc,last.size,last_state,last.flow,is_tail_span?cycles:0);
            };
            for(const auto& span:current.spans) {
                if(batch(span.begin,span.count))continue;
                // A previous branch/call can require one state transition. Keep
                // it exact, then try the remaining same-frame prefix in bulk.
                feed_one(span.begin);
                if(span.count>1 && !batch(span.begin+1,span.count-1))
                    for(size_t index=span.begin+1;index<span.begin+span.count;++index)feed_one(index);
            }
            if(digest_enabled)for(size_t index=0;index<entries.size();++index) {
                const auto& e=entries[index]->entry;const bool last=last_segment&&index+1==entries.size();
                const uint8_t state=e.predicated?2:(last?(pending_executed?0:1):0);
                stream_digest_row(digest_bytes,e.pc,state,last?cycles:0);
            }
        }
        if(digest_enabled)execution.update(digest_bytes.data(),digest_bytes.size());
        pending.clear();pending_cycles=0;
    }
    Json totals() const {
        return Json{{"instructions",instructions},{"executed",executed},{"notTaken",not_taken},
                    {"unknownExecution",unknown},{"ranges",ranges},{"runs",runs},{"rareEvents",events}};
    }
    Json site_json() const {
        std::map<uint32_t,std::array<uint64_t,5>> counts;
        auto aggregate=[&](const Plan& plan) {
            for(const auto* site:plan.entries) {
                auto& row=counts[site->entry.pc];row[0]+=plan.occurrences;
                row[site->entry.predicated?3:1]+=plan.occurrences;
            }
            auto& last=counts[plan.entries.back()->entry.pc];
            last[1]-=plan.tail_not_taken;last[2]+=plan.tail_not_taken;last[4]+=plan.tail_cycles;
        };
        for(const auto& pair:plans)aggregate(pair.second);
        if constexpr(Fast)for(const auto& pair:groups)for(const auto& group:pair.second)aggregate(group->merged);
        Json result=Json::array();
        for(const auto& pair:counts) { const auto& c=pair.second;
            result.push_back(Json::array({pair.first,c[0],c[1],c[2],c[3],c[4]})); }
        return result;
    }
};

using StreamStatistics=StreamStatisticsT<false>;

// Bounded scalar diagnostics; unlike DirectSink, no ever-growing event/fault list.
template<class Statistics> class StreamDecodeSink final : public etm_decode::Sink {
public:
    Statistics& statistics;
    uint64_t packets=0,elements=0,range_instructions=0,cycle_elements=0,cycle_sum=0;
    uint64_t exceptions=0,gaps=0,boundaries=0,invalid=0,overflow=0,unsync=0;
    uint64_t covered=0,overlap=0,packet_end=0,unsync_bytes=0;
    uint32_t protocol;
    std::map<uint16_t,uint64_t> types;
    Json status_json;
    explicit StreamDecodeSink(Statistics& stats,bool v3):statistics(stats),protocol(v3?2:1) {}
    void packet(uint64_t offset,uint32_t type,uint32_t size,const uint8_t* raw) override {
        ++packets;
        overlap+=std::min<uint64_t>(size,packet_end>offset?packet_end-offset:0);
        const uint64_t stop=offset+size;
        if(stop>packet_end)covered+=stop-std::max(offset,packet_end);
        packet_end=std::max(stop,packet_end);
        if(packet_is_unsync(type,protocol)){++unsync;unsync_bytes+=size;}
        if(packet_is_invalid(type,protocol)){++invalid;if(packet_is_overflow(type,protocol))++overflow;}
        statistics.on_packet(uint32_t(offset),size,type,raw);
    }
    void element(const etm_decode::ElemView& e,const char* text) override {
        ++elements;++types[uint16_t(e.etype)];
        if(e.etype==kElementInstrRange) {
            range_instructions+=e.payload;
            statistics.on_range(uint32_t(e.offset),e.start,e.end,e.payload,uint8_t(e.last_exec),e.cycle);
        } else if(e.etype==kElementCycleCount) {
            ++cycle_elements;cycle_sum+=e.cycle;statistics.on_cycle(uint32_t(e.offset),e.cycle,e.payload);
        } else if(is_event_type(e.etype)) {
            if(e.etype==9)++exceptions;
            if(is_boundary_type(e.etype))++boundaries;
            if(is_gap_type(e.etype)||(e.etype==2&&e.payload))++gaps;
            statistics.on_event(uint16_t(e.etype),uint32_t(e.offset),e.payload,e.start,e.end,e.flags,text);
        } else statistics.on_other(uint16_t(e.etype),uint32_t(e.offset));
    }
    void status(uint32_t processed,int code,const char* library,const char* error) override {
        status_json=Json{{"processed",processed},{"lastErrorCode",code},{"library",library},{"lastError",error}};
    }
    Json diagnostics() const {
        Json counts=Json::object();for(auto p:types)counts[std::to_string(p.first)]=p.second;
        return Json{{"packets",packets},{"elements",elements},{"rangeInstructions",range_instructions},
            {"cycleElements",cycle_elements},{"cycleSum",cycle_sum},{"exceptions",exceptions},{"gaps",gaps},
            {"boundaries",boundaries},{"invalid",invalid},{"overflow",overflow},{"unsync",unsync},
            {"covered",covered},{"overlap",overlap},{"packetEnd",packet_end},{"unsyncBytes",unsync_bytes},
            {"types",counts},{"status",status_json}};
    }
};

template<class Statistics> class SimulatedTraceSource final : public etm_decode::StreamSource {
public:
    using Clock=std::chrono::steady_clock;
    struct Chunk { std::vector<uint8_t> data; uint64_t end; double due; };
    std::vector<uint8_t> fixture;
    std::deque<Chunk> queue;
    std::mutex mutex;
    std::condition_variable available;
    std::thread producer;
    bool stopped=false,finished=false,queue_overflow=false;
    std::exception_ptr producer_error;
    uint64_t total=0,offered=0,processed=0,queued=0,max_queued=0,capacity;
    size_t chunk_bytes;
    double rate,snapshot_interval,next_snapshot=0,busy_seconds=0,snapshot_seconds=0;
    double max_latency=0,max_source_lateness=0,current_due=0,last_latency=0;
    uint64_t chunk_count=0,snapshots=0,snapshot_bytes=0;
    size_t irregular_seed=0;
    bool snapshot_analysis;
    Statistics& statistics;
    Clock::time_point started;
    std::ofstream snapshots_out;
    std::vector<double> latencies;
    Json first_snapshot,last_snapshot;
    explicit SimulatedTraceSource(const std::string& input,uint32_t repeat,size_t chunk,uint64_t cap,double bytes_per_second,
                                  double snapshot_ms,bool full_snapshot,bool irregular,Statistics& stats,const fs::path& out)
        : capacity(cap),chunk_bytes(chunk),rate(bytes_per_second),snapshot_interval(snapshot_ms/1000.0),
          snapshot_analysis(full_snapshot),statistics(stats) {
        std::ifstream in(file_path(input),std::ios::binary|std::ios::ate);
        if(!in)fail(kExitInput,"Cannot read replay fixture");const auto bytes=in.tellg();
        if(bytes<=0 || uint64_t(bytes)>(256u<<20))fail(kExitInput,"Replay fixture size limit");
        fixture.resize(size_t(bytes));in.seekg(0);in.read(reinterpret_cast<char*>(fixture.data()),fixture.size());
        if(!in)fail(kExitInput,"Replay fixture read failed");
        total=uint64_t(fixture.size())*repeat;
        if(total>UINT32_MAX || !chunk || chunk>cap)fail(kExitUsage,"Replay size/chunk/queue limit");
        irregular_seed=irregular?12345:0;
        if(snapshot_interval>0) { snapshots_out.open(out/"snapshots.jsonl",std::ios::binary);if(!snapshots_out)fail(kExitIo,"Cannot open snapshots"); }
    }
    ~SimulatedTraceSource() { stop(); }
    void stop() { {std::lock_guard<std::mutex> lock(mutex);stopped=true;} available.notify_all();if(producer.joinable())producer.join(); }
    void start() {
        started=Clock::now();next_snapshot=snapshot_interval;
        if(rate<=0)return;
        producer=std::thread([this] {
#ifdef _WIN32
            HANDLE timer=CreateWaitableTimerExW(nullptr,nullptr,0x00000002,TIMER_ALL_ACCESS);
#endif
            try {
                uint64_t offset=0;
                while(offset<total) {
                    size_t size=next_size(offset);
                    const double due=double(offset+size)/rate;
                    const double wait=due-seconds_since(started);
                    if(wait>0) {
#ifdef _WIN32
                        if(timer) { LARGE_INTEGER interval;interval.QuadPart=-std::max<LONGLONG>(1,LONGLONG(wait*1e7));
                            if(!SetWaitableTimer(timer,&interval,0,nullptr,nullptr,FALSE))throw std::runtime_error("Cannot schedule replay timer");
                            WaitForSingleObject(timer,INFINITE); }
                        else
#endif
                        std::this_thread::sleep_until(started+std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(due)));
                    }
                    Chunk item;item.end=offset+size;item.due=due;fill(item.data,offset,size);
                    {
                        std::lock_guard<std::mutex> lock(mutex);
                        if(stopped)break;
                        max_source_lateness=std::max(max_source_lateness,seconds_since(started)-due);
                        offered=item.end;
                        if(queued+size>capacity) { queue_overflow=true;finished=true;available.notify_all();break; }
                        queued+=size;max_queued=std::max(max_queued,queued);queue.push_back(std::move(item));
                    }
                    available.notify_one();offset+=size;
                }
            } catch(...) { std::lock_guard<std::mutex> lock(mutex);producer_error=std::current_exception(); }
#ifdef _WIN32
            if(timer)CloseHandle(timer);
#endif
            {std::lock_guard<std::mutex> lock(mutex);finished=true;}available.notify_all();
        });
    }
    size_t next_size(uint64_t offset) {
        size_t size=chunk_bytes;
        if(irregular_seed) { irregular_seed=irregular_seed*1664525+1013904223;size=1+irregular_seed%chunk_bytes; }
        return size_t(std::min<uint64_t>(size,total-offset));
    }
    void fill(std::vector<uint8_t>& data,uint64_t offset,size_t size) const {
        data.resize(size);
        for(size_t position=0;position<size;) {
            const size_t begin=size_t((offset+position)%fixture.size());
            const size_t n=std::min(size-position,fixture.size()-begin);
            std::memcpy(data.data()+position,fixture.data()+begin,n);position+=n;
        }
    }
    size_t read(uint8_t* destination,size_t maximum) override {
        if(rate<=0) {
            if(processed==total)return 0;
            std::vector<uint8_t> data;const size_t size=next_size(processed);fill(data,processed,size);
            if(size>maximum)fail(kExitConsistency,"Replay read buffer too small");
            std::memcpy(destination,data.data(),size);offered=processed+size;return size;
        }
        std::unique_lock<std::mutex> lock(mutex);
        available.wait(lock,[this]{return stopped||finished||!queue.empty()||producer_error;});
        if(producer_error)std::rethrow_exception(producer_error);
        if(queue.empty())return 0;
        Chunk item=std::move(queue.front());queue.pop_front();queued-=item.data.size();current_due=item.due;
        if(item.data.size()>maximum)fail(kExitConsistency,"Replay read buffer too small");
        std::memcpy(destination,item.data.data(),item.data.size());return item.data.size();
    }
    void consumed(size_t bytes,double decode_seconds) override {
        busy_seconds+=decode_seconds;processed+=bytes;++chunk_count;
        const double trace_seconds=rate>0?double(processed)/rate:0;
        if(snapshot_interval>0 && trace_seconds>=next_snapshot) {
            const auto snapshot_start=Clock::now();
            std::string analysis=snapshot_analysis?statistics.tracker.analysis_json():std::string();
            FastSha256 hash;if(!analysis.empty())hash.update(analysis.data(),analysis.size());
            Json snapshot{{"processedBytes",processed},{"traceSeconds",trace_seconds},
                          {"instructions",statistics.instructions},{"unknownExecution",statistics.unknown},
                          {"rssBytes",peak_rss_bytes()},{"analysisBytes",analysis.size()},
                          {"analysisSHA256",analysis.empty()?std::string():hash.hex_digest()}};
            {std::lock_guard<std::mutex> lock(mutex);snapshot["queuedBytes"]=queued;}
            if(first_snapshot.is_null())first_snapshot=snapshot;last_snapshot=snapshot;
            snapshots_out<<snapshot.dump()<<'\n';if(!snapshots_out)fail(kExitIo,"Snapshot write failed");
            ++snapshots;snapshot_bytes+=analysis.size();snapshot_seconds+=seconds_since(snapshot_start);
            next_snapshot=trace_seconds+snapshot_interval;
        }
        if(rate>0) {
            last_latency=std::max(0.0,seconds_since(started)-current_due);
            max_latency=std::max(max_latency,last_latency);
            // Fixed histogram samples: at most one million chunk samples.
            if(latencies.size()<1000000)latencies.push_back(last_latency);
        }
    }
    Json metrics() {
        std::sort(latencies.begin(),latencies.end());
        auto percentile=[&](double p){return latencies.empty()?0.0:latencies[std::min(latencies.size()-1,size_t(p*(latencies.size()-1)))];};
        const double wall=seconds_since(started);
        const double duration=rate>0?double(total)/rate:0;
        return Json{{"inputBytes",total},{"offeredBytes",offered},{"processedBytes",processed},{"chunks",chunk_count},
            {"queueCapacityBytes",capacity},{"queuePeakBytes",max_queued},{"queueOverflow",queue_overflow},
            {"wallSeconds",wall},{"decodeBusySeconds",busy_seconds},{"snapshotSeconds",snapshot_seconds},
            {"busyFraction",rate>0&&processed?(busy_seconds+snapshot_seconds)/(double(processed)/rate):0},
            {"processedTraceSeconds",rate>0?double(processed)/rate:0},
            {"scheduledSeconds",duration},{"drainSeconds",duration?std::max(0.0,wall-duration):0},
            {"maxLatencySeconds",max_latency},{"p50LatencySeconds",percentile(.5)},{"p95LatencySeconds",percentile(.95)},
            {"p99LatencySeconds",percentile(.99)},{"lastLatencySeconds",last_latency},
            {"maxProducerLatenessSeconds",max_source_lateness},{"snapshotCount",snapshots},
            {"snapshotRenderedBytes",snapshot_bytes},{"firstSnapshot",first_snapshot},{"lastSnapshot",last_snapshot},
            {"rangePlans",statistics.plans.size()},{"compositePlans",statistics.group_count},{"staticSites",statistics.sites.size()},
            {"maxDeferredSegments",statistics.deferred_peak},{"rssBytes",peak_rss_bytes()}};
    }
};

Json stream_oracle(const std::string& trace,const std::string& config,NativeImage& image,bool aggregate) {
    if(aggregate) {
        // The compact reducer is first checked against BuildVisitor/facts below.
        // This reference still submits the entire concatenated file to OpenCSD
        // in one call, with no chunk boundaries and no synthetic EOT/reset.
        StreamStatistics stats(image,true);
        read_direct(trace,config,false,nullptr,1000000,nullptr,&stats);stats.flush();
        return Json{{"totals",stats.totals()},{"analysis",Json::parse(stats.tracker.analysis_json())},
            {"pcStatistics",stats.site_json()},{"callbackSHA256",stats.transcript.hash.hex_digest()},
            {"executionSHA256",stats.execution.hex_digest()},{"compactReference",true}};
    }
    ReplayCache replay;
    auto counters=read_direct(trace,config,false,nullptr,1000000,nullptr,&replay);
    auto dict=image.dictionary(replay.ranges);
    ReplayDigest transcript;replay.replay(transcript);
    BuildOutput output;
    BuildVisitor visitor(dict,output,true);
    visitor.set_facts_out("<in-memory>",true,counters.logical_seq-counters.event_elements);
    replay.replay(visitor);visitor.finish();
    const auto& facts=visitor.execution_facts();
    std::vector<const StaticEntry*> by_id(dict.entries.size());for(const auto& e:dict.entries)by_id[e.id]=&e;
    std::map<uint32_t,std::array<uint64_t,5>> pc_stats;
    FastSha256 execution;std::vector<uint8_t> rows;rows.reserve(8192*13);size_t cycle_index=0;
    for(size_t n=0;n<facts.fact_ids.size();++n) {
        const auto& e=*by_id.at(facts.fact_ids[n]);const auto state=facts.fact_states[n];uint64_t cycles=0;
        while(cycle_index<facts.fact_cycles.size() && facts.fact_cycles[cycle_index].ordinal==n)cycles+=facts.fact_cycles[cycle_index++].cycles;
        auto& count=pc_stats[e.pc];++count[0];++count[state==0?1:state==1?2:3];count[4]+=cycles;
        stream_digest_row(rows,e.pc,state,cycles);
        if(rows.size()>=8192*13) { execution.update(rows.data(),rows.size());rows.clear(); }
    }
    if(!rows.empty())execution.update(rows.data(),rows.size());
    Json sites=Json::array();for(auto p:pc_stats)sites.push_back(Json::array({p.first,p.second[0],p.second[1],p.second[2],p.second[3],p.second[4]}));
    return Json{{"totals",Json{{"instructions",output.instructions},{"executed",output.executed},{"notTaken",output.not_taken},
        {"unknownExecution",output.unknown},{"ranges",output.ranges},{"runs",output.runs},{"rareEvents",output.rare_events}}},
        {"analysis",Json::parse(visitor.analysis_json())},{"pcStatistics",sites},
        {"callbackSHA256",transcript.hash.hex_digest()},{"executionSHA256",execution.hex_digest()}};
}

int stream_experiment_command(int argc,char** argv,bool oracle) {
    std::string record_path,out_path,trace_path;
    uint32_t repeat=1;size_t chunk=4096;uint64_t capacity=1u<<20;
    double seconds=0,snapshot_ms=100;bool digest=false,irregular=false,full_snapshots=true,aggregate=false;
    for(int n=2;n<argc;++n) {
        const std::string arg=argv[n];
        auto next=[&](){if(n+1>=argc)fail(kExitUsage,"Missing stream option value");return std::string(argv[++n]);};
        if(arg=="--record")record_path=next();else if(arg=="--out")out_path=next();
        else if(arg=="--etm")trace_path=next();else if(arg=="--repeat")repeat=std::stoul(next());
        else if(arg=="--chunk-bytes")chunk=std::stoull(next());else if(arg=="--queue-bytes")capacity=std::stoull(next());
        else if(arg=="--seconds")seconds=std::stod(next());else if(arg=="--snapshot-ms")snapshot_ms=std::stod(next());
        else if(arg=="--aggregate-reference")aggregate=true;
        else if(arg=="--digest")digest=true;else if(arg=="--irregular")irregular=true;
        else if(arg=="--totals-only-snapshots")full_snapshots=false;
        else fail(kExitUsage,"Unknown offline stream option: "+arg);
    }
    if(record_path.empty()||out_path.empty()||!repeat||repeat>1000||seconds<0||snapshot_ms<0||chunk>16u<<20)
        fail(kExitUsage,"Invalid offline stream arguments");
    const auto folder=file_path(record_path),out=file_path(out_path);
    if(fs::exists(out))fail(kExitUsage,"Offline stream output directory must be new");
    fs::create_directories(out);
    std::ifstream metadata_file(folder/"session.json");const Json metadata=Json::parse(metadata_file);
    const auto elf=(folder/"firmware.elf").u8string();NativeImage image(elf);
    std::string config;image.materialize(out,metadata.at("config"),config);
    if(trace_path.empty())trace_path=(folder/"capture.bin").u8string();
    const auto setup_started=std::chrono::steady_clock::now();
    Json result{{"format","etm-stream-experiment/1"},{"offline",true},{"oracle",oracle},{"buildSha",build_sha()},
        {"source",record_path},{"repeat",repeat},{"chunkBytes",chunk},{"digestEnabled",digest},
        {"imageSHA256",image.sha},{"snapshotIntervalMs",snapshot_ms}};
    if(oracle) {
        if(repeat!=1)fail(kExitUsage,"Full reference needs an explicit concatenated --etm file, not repeat");
        result.update(stream_oracle(trace_path,config,image,aggregate));
        result["referenceSeconds"]=seconds_since(setup_started);
    } else {
        const bool etmv3=metadata.at("config").at("protocol")=="ETMv3";
        auto run_case=[&](auto specialization) {
        constexpr bool fast=decltype(specialization)::value;
        StreamStatisticsT<fast> stats(image,digest);StreamDecodeSink<decltype(stats)> sink(stats,etmv3);
        const double rate=seconds>0?double(fs::file_size(file_path(trace_path)))/seconds:0;
        SimulatedTraceSource<decltype(stats)> source(trace_path,repeat,chunk,capacity,rate,snapshot_ms,full_snapshots,irregular,stats,out);
        source.start();const int code=etm_decode::decode_stream(config,sink,source,chunk);
        stats.flush();source.stop();
        result["metrics"]=source.metrics();result["decodeExitCode"]=code;
        result["totals"]=stats.totals();result["diagnostics"]=sink.diagnostics();
        result["analysis"]=Json::parse(stats.tracker.analysis_json());result["pcStatistics"]=stats.site_json();
        if(digest) { result["callbackSHA256"]=stats.transcript.hash.hex_digest();result["executionSHA256"]=stats.execution.hex_digest(); }
        result["complete"]=code==0 && source.processed==source.total && !source.queue_overflow;
        };
        if(etmv3)run_case(std::true_type{});else run_case(std::false_type{});
    }
    std::ofstream output(out/"result.json",std::ios::binary);output<<result.dump(2)<<'\n';output.close();
    if(!output)fail(kExitIo,"Cannot write offline streaming result");
    std::cout<<Json{{"ok",result.value("complete",true)},{"result",(out/"result.json").u8string()}}.dump()<<std::endl;
    return result.value("complete",true)?0:kExitConsistency;
}
